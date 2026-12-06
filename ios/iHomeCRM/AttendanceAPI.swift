import Foundation

struct AttendanceReceipt: Decodable {
    struct User: Decodable { let name: String? }
    let externalId: String
    let status: String
    let acceptedAt: String
    let settings: AttendanceSchedule
    let user: User?
}

private struct AttendanceEnvelope: Decodable {
    let schemaVersion: Int
    let ok: Bool
    let data: AttendanceReceipt
}

private final class DirectConnection: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum AttendanceAPI {
    // Same production receiver as the release variant of iHome Gateway.
    private static let endpoint = URL(string: "https://tryymsxyyckgbrmmvozx.supabase.co/functions/v1/gps-checkin-ingest")!
    private static let session = URLSession(configuration: .ephemeral, delegate: DirectConnection(), delegateQueue: nil)

    static func record(event: String, device: String, time: Date, suffix: String,
                       health: [String: Any], fields: [String: Any] = [:]) throws -> AttendanceRecord {
        let id = AttendanceStorage.hash(device + "|" + suffix)
        var body: [String: Any] = ["event": event, "schemaVersion": 1, "id": id, "deviceId": device,
                                   "recordedAt": AttendanceSchedule.timestamp(time), "device": health]
        for (key, value) in fields { body[key] = value }
        return AttendanceRecord(id: id, payload: try JSONSerialization.data(withJSONObject: body, options: .sortedKeys), time: time)
    }

    static func send(_ record: AttendanceRecord, device: String, statuses: Set<String>) async throws -> AttendanceReceipt {
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = 15
        request.httpBody = record.payload
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer " + (try AttendanceStorage.token(for: device)), forHTTPHeaderField: "Authorization")
        request.setValue(record.id, forHTTPHeaderField: "x-idempotency-key")
        let (bytes, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw AttendanceError.unavailable }
        guard (200...299).contains(http.statusCode) else {
            let error = (try? JSONSerialization.jsonObject(with: bytes) as? [String: String])?["error"]
            // A gateway error is not evidence that the device itself has been revoked.
            if http.statusCode == 401 && error != "unauthorized" || http.statusCode == 403 && error != "forbidden" {
                throw AttendanceError.unavailable
            }
            throw AttendanceError.rejected(http.statusCode)
        }
        guard http.mimeType == "application/json" else { throw AttendanceError.invalidReceipt }
        return try receipt(from: bytes, expectedID: record.id, statuses: statuses)
    }

    static func receipt(from bytes: Data, expectedID: String, statuses: Set<String>) throws -> AttendanceReceipt {
        guard let envelope = try? JSONDecoder().decode(AttendanceEnvelope.self, from: bytes),
              envelope.ok, envelope.schemaVersion == 1, envelope.data.externalId == expectedID,
              statuses.contains(envelope.data.status), AttendanceSchedule.instant(envelope.data.acceptedAt) != nil,
              envelope.data.settings.valid else { throw AttendanceError.invalidReceipt }
        return envelope.data
    }
}
