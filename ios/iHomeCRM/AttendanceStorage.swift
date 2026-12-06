import Foundation
import Security
import CryptoKit

enum AttendanceError: LocalizedError {
    case storage, missingKey, stopped, invalidReceipt, invalidCode, rejected(Int), unavailable

    var errorDescription: String? {
        switch self {
        case .missingKey: return "iPhone đã mất khóa ghép máy. Hãy tạo mã mới trong CRM."
        case .stopped: return "Đã dừng GPS. iPhone không lưu được trạng thái. Hãy giải phóng dung lượng rồi ghép lại."
        case .storage: return "Không đọc hoặc lưu được dữ liệu điểm danh trên iPhone."
        case .invalidReceipt: return "CRM chưa xác nhận dữ liệu. Máy sẽ thử lại."
        case .invalidCode: return "Mã ghép máy phải có 10 ký tự như trên CRM."
        case .rejected(401): return "Mã ghép đã hết hạn hoặc không còn hiệu lực."
        case .rejected(403): return "Tài khoản chưa được phép ghép máy."
        case .rejected(let code): return "CRM từ chối yêu cầu (HTTP \(code))."
        case .unavailable: return "Chưa kết nối được CRM. Kiểm tra mạng rồi thử lại."
        }
    }
}

struct AttendanceRecord: Codable {
    let id: String
    let payload: Data
    let time: Date
}

struct AttendanceDevice: Codable {
    let id: String
    let name: String
    let pairedAt: Date
    var schedule: AttendanceSchedule
    var offset: TimeInterval
    var paused = false
    var refused = false
    var lastSlot: Date?
    var lastDelivered: Date?
    var queue: [AttendanceRecord] = []
}

struct AttendanceState: Codable {
    struct Pending: Codable {
        let codeHash: String
        let id: String
    }
    var pending: Pending?
    var device: AttendanceDevice?
}

enum AttendanceStorage {
    private static func stateURL() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var dir = base.appendingPathComponent("Attendance", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try dir.setResourceValues(flags)
        return dir.appendingPathComponent("state.json")
    }

    static func read() throws -> AttendanceState {
        let url = try stateURL()
        do { return try JSONDecoder().decode(AttendanceState.self, from: Data(contentsOf: url)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return AttendanceState() }
    }

    static func save(_ state: AttendanceState) throws {
        try JSONEncoder().encode(state).write(to: stateURL(), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func hash(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func query(_ id: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.ihomecrm.mobile.attendance",
         kSecAttrAccount as String: id]
    }

    static func newKey(for id: String) throws {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw AttendanceError.storage }
        var item = query(id)
        item[kSecValueData as String] = Data(bytes)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw AttendanceError.storage }
    }

    static func token(for id: String) throws -> String {
        var item = query(id)
        item[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(item as CFDictionary, &result)
        if status == errSecItemNotFound { throw AttendanceError.missingKey }
        guard status == errSecSuccess,
              let bytes = result as? Data, bytes.count == 32 else { throw AttendanceError.storage }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    static func removeKey(_ id: String?) {
        if let id { SecItemDelete(query(id) as CFDictionary) }
    }
}
