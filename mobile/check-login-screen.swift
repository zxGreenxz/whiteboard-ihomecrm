import Foundation
import Vision

// Recognize the real WKWebView login page without entering credentials in CI.
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
let screenshot = URL(fileURLWithPath: CommandLine.arguments[1])
try VNImageRequestHandler(url: screenshot).perform([request])
let text = (request.results ?? [])
    .compactMap { $0.topCandidates(1).first?.string }
    .joined(separator: " ")
    .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "vi"))
let project = CommandLine.arguments[2] == "greenx" ? "greenx pro" : "ihome crm free"
exit(text.contains("tai khoan") && text.contains("mat khau") && text.contains(project) ? 0 : 1)
