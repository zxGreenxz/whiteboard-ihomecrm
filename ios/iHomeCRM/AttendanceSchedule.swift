import Foundation

// Times are server instants. Working days and the inclusive slot grid use the CRM timezone.
struct AttendanceSchedule: Codable {
    let version: Int
    let enabled: Bool
    let applies: Bool
    let intervalMin: Int
    let toleranceMin: Int
    let windows: [[String]]
    let skipSunday: Bool
    let offDates: [String]
    let tz: String
    let serverNow: String

    static func instant(_ value: String) -> Date? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions.insert(.withFractionalSeconds)
        return iso.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    static func timestamp(_ date: Date) -> String {
        let iso = ISO8601DateFormatter()
        iso.formatOptions.insert(.withFractionalSeconds)
        return iso.string(from: date)
    }

    private func minute(_ text: String) -> Int? {
        guard text.range(of: #"^([01][0-9]|2[0-3]):[0-5][0-9]$"#, options: .regularExpression) != nil,
              let hours = Int(text.prefix(2)), let minutes = Int(text.suffix(2)) else { return nil }
        return hours * 60 + minutes
    }

    var valid: Bool {
        version >= 0 && [15, 30, 60].contains(intervalMin) && [5, 10, 15].contains(toleranceMin)
            && TimeZone(identifier: tz) != nil && Self.instant(serverNow) != nil
            && windows.allSatisfy { pair in
                guard pair.count == 2, let start = minute(pair[0]), let end = minute(pair[1]) else { return false }
                return start < end
            }
    }

    struct Window {
        let start: Date
        let lastMinute: Date

        func accepts(sample: Date, sessionStart: Date, phoneNow: Date, offset: TimeInterval) -> Bool {
            sample >= sessionStart && sample <= phoneNow && contains(sample.addingTimeInterval(offset))
        }

        func contains(_ date: Date) -> Bool {
            date >= start && date < lastMinute.addingTimeInterval(60)
        }
    }

    func shifts(on day: Date) -> [Window] {
        guard enabled, applies, valid, let zone = TimeZone(identifier: tz),
              let issued = Self.instant(serverNow) else { return [] }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let start = calendar.startOfDay(for: day)
        // CRM supplies approved leave and holidays for today and the following 14 days.
        guard let horizon = calendar.date(byAdding: .day, value: 15, to: calendar.startOfDay(for: issued)),
              start < horizon, !(skipSunday && calendar.component(.weekday, from: day) == 1) else { return [] }
        let parts = calendar.dateComponents([.year, .month, .day], from: day)
        let dateKey = String(format: "%04d-%02d-%02d", parts.year!, parts.month!, parts.day!)
        guard !offDates.contains(dateKey) else { return [] }
        return windows.compactMap { pair in
            guard let first = minute(pair[0]), let last = minute(pair[1]) else { return nil }
            return Window(start: start.addingTimeInterval(Double(first * 60)),
                          lastMinute: start.addingTimeInterval(Double(last * 60)))
        }
    }

    func slot(at now: Date, in shift: Window, since activation: Date) -> Date? {
        guard shift.contains(now) else { return nil }
        let interval = Double(intervalMin * 60)
        let slot = shift.start.addingTimeInterval(floor(now.timeIntervalSince(shift.start) / interval) * interval)
        guard slot >= activation, slot <= shift.lastMinute, now.timeIntervalSince(slot) <= Double(toleranceMin * 60) else { return nil }
        return slot
    }
}
