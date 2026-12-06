import UIKit
import CoreLocation
import BackgroundTasks
import Combine

@MainActor
final class AttendanceTracker: NSObject, ObservableObject, CLLocationManagerDelegate {
    static let shared = AttendanceTracker()
    static let refreshID = "com.ihomecrm.mobile.attendance.refresh"
    private let manager = CLLocationManager()
    private var state = AttendanceState()
    private var loaded = false
    private var timer: Timer?
    private var locationSessionStart: Date?
    private var candidate: CLLocation?
    private var captureStarted: Date?
    private var capturingSlot: Date?
    private var deliveryTask: Task<Bool, Never>?
    private var healthAllowedAfter = Date.distantPast
    private var nextNetwork = Date.distantPast
    private var nextHealth = Date.distantPast
    private(set) var pairing = false
    private(set) var message = ""
    var device: AttendanceDevice? { state.device }
    var permission: CLAuthorizationStatus { manager.authorizationStatus }

    func start() {
        manager.delegate = self
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        manager.pausesLocationUpdatesAutomatically = false
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshID, using: .main) { task in
            Task { @MainActor in self.refresh(task) }
        }
        foreground()
    }

    func foreground() {
        if !loaded {
            do {
                let saved = try AttendanceStorage.read()
                if let id = saved.device?.id { _ = try AttendanceStorage.token(for: id) }
                state = saved
                loaded = true
            } catch AttendanceError.missingKey {
                state.device = nil
                loaded = true
                report(AttendanceError.missingKey.localizedDescription)
            }
            catch { report(AttendanceError.storage.localizedDescription); return }
        }
        nextNetwork = .distantPast
        nextHealth = .distantPast
        armTimer()
        tick()
    }

    func enteredBackground() {
        capture()
        scheduleRefresh()
    }

    private func scheduleRefresh() {
        guard let device else { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.refreshID); return }
        let now = Date().addingTimeInterval(device.offset)
        let nextStart = [now, now.addingTimeInterval(86400)].flatMap { device.schedule.shifts(on: $0) }
            .map(\.start).filter { $0 > now }.min()
        let delay = min(900, nextStart?.timeIntervalSince(now) ?? 900)
        let request = BGAppRefreshTaskRequest(identifier: Self.refreshID)
        request.earliestBeginDate = Date().addingTimeInterval(delay)
        do { try BGTaskScheduler.shared.submit(request) }
        catch { report("iOS chưa cho phép làm mới nền. Hãy kiểm tra cài đặt Làm mới ứng dụng trong nền.") }
    }

    private func refresh(_ task: BGTask) {
        scheduleRefresh()
        capture()
        let running = delivery()
        var finished = false
        func complete(_ success: Bool) {
            guard !finished else { return }
            finished = true
            task.expirationHandler = nil
            task.setTaskCompleted(success: success)
        }
        task.expirationHandler = {
            Task { @MainActor in
                guard !finished else { return }
                running.cancel()
                complete(false)
            }
        }
        Task { @MainActor in complete(await running.value) }
    }

    private func commit(_ update: (inout AttendanceState) -> Void) throws {
        guard loaded else { throw AttendanceError.storage }
        var next = state
        update(&next)
        do { try AttendanceStorage.save(next) } catch { throw AttendanceError.storage }
        state = next
        notify()
    }

    // A stop takes effect even if storage is full. On persistence failure discard the key
    // so a later launch cannot reactivate the previous on-disk pairing.
    private func stopDevice(_ change: (inout AttendanceState) -> Void) throws {
        let id = device?.id
        resetCapture()
        change(&state)
        notify()
        do { try AttendanceStorage.save(state) }
        catch {
            state.device = nil
            AttendanceStorage.removeKey(id)
            armTimer()
            scheduleRefresh()
            throw AttendanceError.stopped
        }
    }

    private func notify() { objectWillChange.send() }
    private func report(_ text: String) { if message != text { message = text; notify() } }

    func pair(_ raw: String) async {
        guard !pairing else { return }
        let code = raw.uppercased().filter { !$0.isWhitespace && $0 != "-" }
        guard code.range(of: #"^[A-HJ-NP-Z2-9]{10}$"#, options: .regularExpression) != nil else {
            report(AttendanceError.invalidCode.localizedDescription); return
        }
        pairing = true
        report("Đang ghép iPhone với CRM…")
        defer { pairing = false; notify() }
        do {
            let hash = AttendanceStorage.hash(code)
            let id: String
            if let pending = state.pending, pending.codeHash == hash {
                id = pending.id
            } else {
                id = UUID().uuidString.lowercased()
                let old = state.pending?.id
                try AttendanceStorage.newKey(for: id)
                do { try commit { $0.pending = .init(codeHash: hash, id: id) } }
                catch { AttendanceStorage.removeKey(id); throw error }
                AttendanceStorage.removeKey(old)
            }
            let start = Date()
            let event = try AttendanceAPI.record(event: "device.pair", device: id, time: start, suffix: "pair|" + code,
                                                 health: health(paused: false), fields: ["pairCode": code])
            let receipt = try await AttendanceAPI.send(event, device: id, statuses: ["paired"])
            let old = device?.id
            let paired = AttendanceDevice(id: id, name: receipt.user?.name ?? "", pairedAt: AttendanceSchedule.instant(receipt.acceptedAt)!,
                                          schedule: receipt.settings, offset: offset(receipt, start))
            try commit { $0.device = paired; $0.pending = nil }
            AttendanceStorage.removeKey(old)
            healthAllowedAfter = Date().addingTimeInterval(61)
            resetCapture()
            report("Đã ghép iPhone. Kiểm tra quyền vị trí để ghi hành trình.")
            armTimer()
            scheduleRefresh()
            if permission == .notDetermined { manager.requestWhenInUseAuthorization() }
            foreground()
        } catch { report(text(for: error)) }
    }

    func requestPermission() {
        switch permission {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse: manager.requestAlwaysAuthorization()
        default:
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
        }
    }

    func togglePause() {
        guard let device else { return }
        do {
            if device.paused { try commit { $0.device?.paused = false } }
            else { try stopDevice { $0.device?.paused = true } }
            report(device.paused ? "Đã tiếp tục điểm danh." : "Đã tạm dừng điểm danh.")
            foreground()
        } catch { report(text(for: error)) }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        nextHealth = .distantPast
        tick()
        notify()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let sessionStart = locationSessionStart, let device, !device.paused, !device.refused else { return }
        let now = Date().addingTimeInterval(device.offset)
        guard let shift = device.schedule.shifts(on: now).first(where: { $0.contains(now) }) else { tick(); return }
        for fix in locations where fix.horizontalAccuracy >= 0 && CLLocationCoordinate2DIsValid(fix.coordinate) {
            guard shift.accepts(sample: fix.timestamp, sessionStart: sessionStart, phoneNow: Date(), offset: device.offset) else { continue }
            if candidate == nil || fix.timestamp >= candidate!.timestamp { candidate = fix }
        }
        tick()
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .denied { resetCapture(); notify() }
    }

    private func armTimer() {
        if device == nil { timer?.invalidate(); timer = nil; return }
        guard timer == nil else { return }
        timer = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { _ in
            Task { @MainActor in self.tick() }
        }
    }

    private func tick() {
        capture()
        guard let device, Date() >= nextNetwork,
              !device.queue.isEmpty || Date() >= max(nextHealth, healthAllowedAfter) else { return }
        _ = delivery()
    }

    private func delivery() -> Task<Bool, Never> {
        if let current = deliveryTask { return current }
        let task = Task { @MainActor in
            let result = await deliver()
            deliveryTask = nil
            return result
        }
        deliveryTask = task
        return task
    }

    private func resetCapture() {
        if locationSessionStart != nil { manager.stopUpdatingLocation(); locationSessionStart = nil }
        captureStarted = nil
        capturingSlot = nil
        candidate = nil
    }

    private func capture() {
        guard let device, !device.refused else { resetCapture(); return }
        let now = Date().addingTimeInterval(device.offset)
        guard let shift = device.schedule.shifts(on: now).first(where: { $0.contains(now) }) else { resetCapture(); return }
        let permitted = permission == .authorizedAlways || (permission == .authorizedWhenInUse && UIApplication.shared.applicationState == .active)
        if !device.paused && permitted {
            if locationSessionStart == nil {
                manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
                manager.distanceFilter = kCLDistanceFilterNone
                locationSessionStart = Date()
                manager.startUpdatingLocation()
            }
        } else { resetCapture() }
        guard let slot = device.schedule.slot(at: now, in: shift, since: device.pairedAt),
              slot > (device.lastSlot ?? .distantPast) else { return }
        var fix: [String: Any] = ["status": "none"]
        let reason: Any
        if device.paused { reason = "paused" }
        else if !permitted { reason = "permission_denied" }
        else {
            if capturingSlot != slot { capturingSlot = slot; captureStarted = Date() }
            let elapsed = Date().timeIntervalSince(captureStarted ?? Date())
            let sample = candidate
            let age = sample.map { Date().timeIntervalSince($0.timestamp) } ?? .infinity
            if (age > 5 || (sample?.horizontalAccuracy ?? .infinity) > 100) && elapsed < 30
                && now.addingTimeInterval(10) < shift.lastMinute.addingTimeInterval(60)
                && now.addingTimeInterval(10) < slot.addingTimeInterval(Double(device.schedule.toleranceMin * 60)) { return }
            if let sample, let start = locationSessionStart, age <= 120,
               shift.accepts(sample: sample.timestamp, sessionStart: start, phoneNow: Date(), offset: device.offset) {
                fix = ["status": age <= 5 ? "fresh" : "stale", "lat": sample.coordinate.latitude,
                       "lng": sample.coordinate.longitude, "accuracyM": sample.horizontalAccuracy, "provider": "corelocation",
                       "ageMs": Int(age * 1000), "mock": sample.sourceInformation?.isSimulatedBySoftware ?? false]
                reason = NSNull()
            } else { reason = "timeout" }
        }
        do {
            let stamp = AttendanceSchedule.timestamp(slot)
            let event = try AttendanceAPI.record(event: "location.ping", device: device.id, time: now, suffix: stamp,
                health: health(paused: device.paused).filter { $0.key == "batteryPct" }, fields: ["slotAt": stamp, "settingsVersion": device.schedule.version,
                                                             "fix": fix, "reason": reason])
            // Queue and watermark commit together. Retries always use the exact same body.
            try commit { state in
                state.device?.queue.removeAll { now.timeIntervalSince($0.time) >= 14 * 86400 }
                state.device?.queue.append(event)
                state.device?.lastSlot = slot
            }
        } catch { report(text(for: error)) }
    }

    private func health(paused: Bool) -> [String: Any] {
        let phone = UIDevice.current
        phone.isBatteryMonitoringEnabled = true
        var data: [String: Any] = ["manufacturer": "Apple", "model": phone.model, "paused": paused,
            "appVersion": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1",
            "charging": phone.batteryState == .charging || phone.batteryState == .full,
            "powerSave": ProcessInfo.processInfo.isLowPowerModeEnabled,
            "locationPermission": permission == .authorizedAlways ? "always" : permission == .authorizedWhenInUse ? "while_in_use" : "denied"]
        if phone.batteryLevel >= 0 { data["batteryPct"] = Int((phone.batteryLevel * 100).rounded()) }
        return data
    }

    private func offset(_ receipt: AttendanceReceipt, _ start: Date) -> TimeInterval {
        let midpoint = start.addingTimeInterval(Date().timeIntervalSince(start) / 2)
        return AttendanceSchedule.instant(receipt.settings.serverNow)!.timeIntervalSince(midpoint)
    }

    private func text(for error: Error) -> String {
        (error as? AttendanceError)?.localizedDescription ?? AttendanceError.unavailable.localizedDescription
    }

    private func deliver() async -> Bool {
        guard let active = device else { return true }
        guard Date() >= nextNetwork, !Task.isCancelled else { return false }
        var attemptedID: String?
        do {
            if Date() >= max(nextHealth, healthAllowedAfter) || active.refused {
                let start = Date()
                let now = start.addingTimeInterval(active.offset)
                let event = try AttendanceAPI.record(event: "device.state", device: active.id, time: now,
                    suffix: "state|" + AttendanceSchedule.timestamp(now), health: health(paused: active.paused))
                nextHealth = start.addingTimeInterval(900)
                let response = try await AttendanceAPI.send(event, device: active.id, statuses: ["state"])
                guard device?.id == active.id else { return false }
                healthAllowedAfter = Date().addingTimeInterval(61)
                try apply(response, started: start)
                if active.refused { report("CRM đã cho phép điểm danh trở lại.") }
                else if message == "Chưa đồng bộ được GPS. iPhone sẽ gửi lại khi có kết nối." { report("") }
                capture()
            }
            while !Task.isCancelled, let current = device, current.id == active.id, !current.refused,
                  let event = current.queue.first {
                let start = Date()
                attemptedID = event.id
                let response = try await AttendanceAPI.send(event, device: active.id, statuses: ["accepted", "duplicate", "ignored_out_of_window", "ignored_off_day"])
                guard device?.id == active.id else { return false }
                try apply(response, started: start, finished: event.id)
                attemptedID = nil
            }
            return !Task.isCancelled
        } catch {
            guard !Task.isCancelled else { return false }
            guard device?.id == active.id else { return false }
            do {
                switch error {
                case AttendanceError.rejected(401):
                    try stopDevice { $0.device = nil }
                    AttendanceStorage.removeKey(active.id)
                    resetCapture(); armTimer(); scheduleRefresh()
                    report("CRM đã gỡ máy. Tạo mã mới để ghép lại iPhone.")
                case AttendanceError.rejected(403):
                    try stopDevice { $0.device?.refused = true }
                    nextNetwork = Date().addingTimeInterval(900)
                    report("CRM đã dừng quyền điểm danh của máy.")
                case AttendanceError.rejected(400), AttendanceError.rejected(409):
                    if let attemptedID {
                        try commit { $0.device?.queue.removeAll { $0.id == attemptedID } }
                    }
                    nextNetwork = Date().addingTimeInterval(60)
                    report("CRM từ chối một bản ghi. Kiểm tra các mốc trên CRM.")
                default:
                    nextNetwork = Date().addingTimeInterval(60)
                    nextHealth = .distantPast
                    report("Chưa đồng bộ được GPS. iPhone sẽ gửi lại khi có kết nối.")
                }
            } catch { report(text(for: error)) }
            return false
        }
    }

    private func apply(_ receipt: AttendanceReceipt, started: Date, finished: String? = nil) throws {
        try commit { state in
            state.device?.schedule = receipt.settings
            state.device?.offset = offset(receipt, started)
            state.device?.refused = false
            if let finished {
                state.device?.queue.removeAll { $0.id == finished }
                if ["accepted", "duplicate"].contains(receipt.status) {
                    state.device?.lastDelivered = AttendanceSchedule.instant(receipt.acceptedAt)
                }
            }
        }
    }
}
