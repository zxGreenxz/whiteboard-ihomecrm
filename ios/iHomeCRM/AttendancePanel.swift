import SwiftUI
import CoreLocation

@MainActor
struct AttendancePanel: View {
    @Environment(\.dismiss) private var dismiss
    @State private var code: String
    @State private var confirming = false
    @ObservedObject private var tracker = AttendanceTracker.shared

    init(code: String = "") { _code = State(initialValue: code) }

    var body: some View {
        NavigationStack {
            Form {
                if let device = tracker.device {
                    Section("iPhone đã ghép") {
                        LabeledContent("Nhân viên", value: device.name)
                        LabeledContent("Điểm danh", value: device.paused ? "Tạm dừng" : device.refused ? "CRM đã dừng quyền" : "Đã bật")
                        LabeledContent("Chờ gửi", value: "\(device.queue.count) mốc")
                        if let last = device.lastDelivered {
                            LabeledContent("CRM nhận gần nhất", value: last.formatted(date: .abbreviated, time: .shortened))
                        }
                        Button(device.paused ? "Tiếp tục ghi GPS" : "Tạm dừng ghi GPS") { tracker.togglePause() }
                    }
                    Section("Lịch từ CRM") {
                        if device.schedule.enabled && device.schedule.applies {
                            Text("Mỗi \(device.schedule.intervalMin) phút · \(device.schedule.tz)")
                            ForEach(device.schedule.windows.indices, id: \.self) { index in
                                Text(device.schedule.windows[index].joined(separator: " – "))
                            }
                        } else { Text("Hiện chưa có lịch điểm danh áp dụng.") }
                    }
                    Section("Định vị khi khóa màn hình") {
                        Text(tracker.permission == .authorizedAlways ? "iPhone đã cho phép vị trí Luôn luôn." :
                                "Chọn Vị trí → Luôn luôn và bật Vị trí chính xác trong Cài đặt của iHomeCRM.")
                        Button(tracker.permission == .authorizedAlways ? "Mở cài đặt iPhone" : "Cấp quyền vị trí") {
                            tracker.requestPermission()
                        }
                        if tracker.permission == .authorizedWhenInUse {
                            Link("Mở cài đặt iHomeCRM", destination: URL(string: UIApplication.openSettingsURLString)!)
                        }
                    }
                }
                Section(tracker.device == nil ? "Ghép iPhone" : "Đổi người ghép") {
                    Text("Trong CRM, mở Điểm danh tự động và chọn Tạo mã ghép máy.")
                    TextField("Mã ghép 10 ký tự", text: $code)
                        .textInputAutocapitalization(.characters).autocorrectionDisabled().privacySensitive()
                    Button("Ghép và bật điểm danh") { confirming = true }
                        .disabled(tracker.pairing || code.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                if !tracker.message.isEmpty { Section { Text(tracker.message) } }
            }
            .navigationTitle("Điểm danh GPS")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Đóng") { dismiss() } } }
            .alert("Cho phép ghi hành trình trong ca?", isPresented: $confirming) {
                Button("Hủy", role: .cancel) {}
                Button("Đồng ý và ghép") {
                    Task { await tracker.pair(code); if tracker.device != nil { code = "" } }
                }
            } message: {
                Text("iPhone sẽ gửi vị trí theo lịch CRM, kể cả khi khóa màn hình. Chủ công ty có thể xem hành trình. Bạn có thể tạm dừng tại đây. Ghép máy mới sẽ thay máy đã ghép cho nhân viên.")
            }
        }
        .onAppear { tracker.foreground() }
    }
}
