import Foundation

@main
enum AttendanceChecks {
    static func main() throws {
        let calendar: [String: Any] = [
            "version": 4, "enabled": true, "applies": true, "intervalMin": 15, "toleranceMin": 5,
            "windows": [["08:00", "09:00"], ["13:00", "14:00"]], "skipSunday": true,
            "offDates": ["2026-12-08"], "tz": "Asia/Ho_Chi_Minh", "serverNow": "2026-12-04T00:00:00.015Z"]
        func schedule(_ changes: [String: Any] = [:]) throws -> AttendanceSchedule {
            try JSONDecoder().decode(AttendanceSchedule.self, from: JSONSerialization.data(withJSONObject: calendar.merging(changes) { _, new in new }))
        }
        let monday = AttendanceSchedule.instant("2026-12-07T01:00:00Z")!
        let s = try schedule()
        let first = s.shifts(on: monday)[0]
        precondition(first.start == monday && s.shifts(on: monday).count == 2)
        let resumed = monday.addingTimeInterval(180)
        let now = resumed.addingTimeInterval(20)
        precondition(!first.accepts(sample: resumed.addingTimeInterval(-1), sessionStart: resumed, phoneNow: now, offset: 0))
        precondition(first.accepts(sample: resumed, sessionStart: resumed, phoneNow: now, offset: 0))
        precondition(!first.accepts(sample: now.addingTimeInterval(1), sessionStart: resumed, phoneNow: now, offset: 0))
        for minute in [0, 15, 30, 45, 60] {
            let at = monday.addingTimeInterval(Double(60 * minute))
            precondition(s.slot(at: at, in: first, since: monday) == at)
            precondition(s.slot(at: at.addingTimeInterval(10), in: first, since: monday) == at)
        }
        precondition(s.slot(at: monday.addingTimeInterval(301), in: first, since: monday) == nil)
        precondition(s.slot(at: monday.addingTimeInterval(15), in: first, since: monday.addingTimeInterval(1)) == nil)
        precondition(!first.contains(monday.addingTimeInterval(61 * 60)))
        precondition(s.shifts(on: monday.addingTimeInterval(-86400)).isEmpty) // Sunday
        precondition(s.shifts(on: monday.addingTimeInterval(86400)).isEmpty) // approved leave
        precondition(s.shifts(on: monday.addingTimeInterval(15 * 86400)).isEmpty)
        for change: [String: Any] in [["applies": false], ["enabled": false], ["intervalMin": 0], ["tz": "invalid"], ["windows": [["09:00", "08:00"]]]] {
            let changed = try schedule(change)
            precondition(changed.shifts(on: monday).isEmpty)
        }
        let device = UUID().uuidString.lowercased()
        let stamp = AttendanceSchedule.timestamp(monday)
        let record = try AttendanceAPI.record(event: "location.ping", device: device, time: monday,
            suffix: stamp, health: [:], fields: ["slotAt": stamp, "settingsVersion": 4, "fix": ["status": "none"], "reason": "paused"])
        let wire = try JSONSerialization.jsonObject(with: record.payload) as! [String: Any]
        precondition(wire["id"] as? String == AttendanceStorage.hash(device + "|" + stamp))
        precondition((wire["fix"] as? [String: String]) == ["status": "none"])
        var paired = AttendanceDevice(id: device, name: "Fixture", pairedAt: monday, schedule: s, offset: 0)
        paired.queue.append(record)
        paired.lastSlot = monday
        let saved = try JSONEncoder().encode(AttendanceState(device: paired))
        let restored = try JSONDecoder().decode(AttendanceState.self, from: saved)
        precondition(restored.device?.queue.first?.payload == record.payload && restored.device?.lastSlot == monday)
        let response: [String: Any] = ["schemaVersion": 1, "ok": true,
            "data": ["externalId": record.id, "acceptedAt": stamp, "status": "duplicate", "settings": calendar]]
        let bytes = try JSONSerialization.data(withJSONObject: response)
        let ok = try AttendanceAPI.receipt(from: bytes, expectedID: record.id, statuses: ["accepted", "duplicate"])
        precondition(ok.status == "duplicate")
        precondition((try? AttendanceAPI.receipt(from: bytes, expectedID: "another", statuses: ["duplicate"])) == nil)
        precondition((try? AttendanceAPI.receipt(from: bytes, expectedID: record.id, statuses: ["paired"])) == nil)
    }
}
