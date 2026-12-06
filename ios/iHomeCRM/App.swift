import UIKit
import WebKit
import SafariServices
import SwiftUI
import UserNotifications
import Security

// A device-only revocation credential lets a shared phone finish an offline logout
// before another CRM account registers it. The server stores only its SHA-256 digest.
private enum PushBinding {
    private static var key: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.ihomecrm.mobile.push", kSecAttrAccount as String: "registration"]
    }
    static func read() throws -> [String: String] {
        var query = key
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return [:] }
        guard status == errSecSuccess, let data = result as? Data else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
        return try JSONDecoder().decode([String: String].self, from: data)
    }
    static func bind(userId: String, deviceId: String) throws -> [String: String] {
        let old = try read()
        if old["userId"] == userId && old["deviceId"] == deviceId { return old }
        let proof = (UUID().uuidString + UUID().uuidString).replacingOccurrences(of: "-", with: "").lowercased()
        let next = ["userId": userId, "deviceId": deviceId, "proof": proof]
        let bytes = try JSONEncoder().encode(next)
        var item = key
        item[kSecValueData as String] = bytes
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        var status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(key as CFDictionary, [kSecValueData as String: bytes] as CFDictionary)
        }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        return next
    }
}

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    var window: UIWindow?
    private var tokenReplies: [(Any?, String?) -> Void] = []
    private var registrationAttempt: UUID?
    private var updatedToken: String?
    private var suspended = false
    private(set) var optInGeneration = 0
    private let tapKey = "crm.pendingNotificationTap"

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        let window = UIWindow(frame: UIScreen.main.bounds)
        // The site only has a light theme; keep native chrome (status bar, alerts, pickers) light in Dark Mode too.
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = Browser()
        window.makeKeyAndVisible()
        self.window = window
        AttendanceTracker.shared.start()
        if let shortcut = options?[.shortcutItem] as? UIApplicationShortcutItem, shortcut.type == "com.ihomecrm.mobile.attendance" {
            DispatchQueue.main.async { (window.rootViewController as? Browser)?.showAttendance() }
            return false
        }
        return true
    }

    func register(reply: @escaping (Any?, String?) -> Void) {
        suspended = false
        if let token = updatedToken { updatedToken = nil; reply(token, nil); return }
        tokenReplies.append(reply)
        guard registrationAttempt == nil else { return }
        let attempt = UUID()
        registrationAttempt = attempt
        UIApplication.shared.registerForRemoteNotifications()
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in
            guard self?.registrationAttempt == attempt else { return }
            self?.finishRegistration(nil, "iPhone chưa nhận được mã đăng ký từ Apple.")
        }
    }
    private func finishRegistration(_ token: String?, _ error: String?) {
        let replies = tokenReplies
        tokenReplies.removeAll()
        registrationAttempt = nil
        for reply in replies { reply(token, error) }
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        if !tokenReplies.isEmpty { finishRegistration(token, nil); return }
        guard !suspended, UserDefaults.standard.bool(forKey: "crm.pushOptIn") else { return }
        updatedToken = token
        (window?.rootViewController as? Browser)?.signalToken()
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        finishRegistration(nil, error.localizedDescription)
    }
    func unregister(suspendOnly: Bool = false) {
        optInGeneration += 1
        suspended = true
        updatedToken = nil
        if !suspendOnly { UserDefaults.standard.set(false, forKey: "crm.pushOptIn") }
        finishRegistration(nil, "Đã tắt đăng ký nhận thông báo.")
        UIApplication.shared.unregisterForRemoteNotifications()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        if !suspendOnly { UserDefaults.standard.removeObject(forKey: tapKey) }
    }
    func pendingTap() -> [String: Any]? { UserDefaults.standard.dictionary(forKey: tapKey) }
    func acknowledgeTap(_ id: String) {
        if pendingTap()?["id"] as? String == id { UserDefaults.standard.removeObject(forKey: tapKey) }
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let crm = response.notification.request.content.userInfo["crm"] as? [String: Any],
              let user = crm["userId"] as? String else { completionHandler(); return }
        // Store only routing metadata. WebKit may still be loading, offline or waiting for login.
        var tap: [String: Any] = ["id": UUID().uuidString, "userId": user,
            "notificationIds": crm["notificationIds"] as? [String] ?? [], "url": crm["url"] as? String ?? "/notifications"]
        if let org = crm["organizationId"] as? String { tap["organizationId"] = org }
        UserDefaults.standard.set(tap, forKey: tapKey)
        DispatchQueue.main.async {
            (self.window?.rootViewController as? Browser)?.signalTap()
            completionHandler()
        }
    }

    func applicationDidBecomeActive(_ application: UIApplication) { AttendanceTracker.shared.foreground() }
    func applicationDidEnterBackground(_ application: UIApplication) { AttendanceTracker.shared.enteredBackground() }

    func application(_ application: UIApplication, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        guard shortcutItem.type == "com.ihomecrm.mobile.attendance", let browser = window?.rootViewController as? Browser else {
            completionHandler(false); return
        }
        browser.showAttendance()
        completionHandler(true)
    }
}

final class Browser: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandlerWithReply {
    private static let home = URL(string: "https://ptcrm.vercel.app/")!
    private let web: WKWebView
    private let popup: Bool
    private var fileDestinations: [ObjectIdentifier: URL] = [:]
    private let errorView = UIStackView()
    private let progress = UIActivityIndicatorView(style: .medium)

    init(configuration: WKWebViewConfiguration = WKWebViewConfiguration(), popup: Bool = false) {
        if !popup {
            configuration.applicationNameForUserAgent = (configuration.applicationNameForUserAgent ?? "") + " iHomeCRM-Attendance/1"
        }
        web = WKWebView(frame: .zero, configuration: configuration)
        self.popup = popup
        super.init(nibName: nil, bundle: nil)
        if !popup {
            let stopPushOnSignOut = WKUserScript(source: """
                window.addEventListener('ihome-auth-left', () => {
                    window.webkit.messageHandlers.ihomePublicPush.postMessage({ action: 'suspend' })
                        .catch(error => console.warn('[push] suspend', error));
                });
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
            web.configuration.userContentController.addUserScript(stopPushOnSignOut)
            web.configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "ihomePublicPush")
        }
    }
    required init?(coder: NSCoder) { fatalError("init(coder:)") }

    override var preferredStatusBarStyle: UIStatusBarStyle { .darkContent }

    func signalTap() {
        if presentedViewController != nil { dismiss(animated: false) }
        web.evaluateJavaScript("window.dispatchEvent(new Event('ihome-public-push-tap'))", completionHandler: nil)
    }
    func signalToken() {
        web.evaluateJavaScript("window.dispatchEvent(new Event('ihome-public-push-token'))", completionHandler: nil)
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.webView === web, message.frameInfo.isMainFrame, origin.protocol == "https",
              origin.host == Self.home.host, [0, 443].contains(origin.port),
              let app = UIApplication.shared.delegate as? AppDelegate,
              let request = message.body as? [String: String], let action = request["action"] else {
            replyHandler(nil, "Nguồn yêu cầu không hợp lệ."); return
        }
        // A suspended session cannot resume a registration that was waiting on a network response.
        let generation = String(app.optInGeneration)
        if ["request", "bind", "register"].contains(action) && request["generation"] != generation {
            replyHandler(nil, "Phiên đăng ký thông báo trên iPhone đã thay đổi."); return
        }
        if action == "unregister", let expected = request["generation"], expected != generation {
            replyHandler(true, nil); return
        }
        let center = UNUserNotificationCenter.current()
        switch action {
        case "generation": replyHandler(generation, nil)
        case "binding", "bind":
            do {
                if action == "binding" { replyHandler(try PushBinding.read(), nil); return }
                guard let userId = request["id"], UUID(uuidString: userId) != nil,
                      let deviceId = UIDevice.current.identifierForVendor?.uuidString.lowercased() else {
                    replyHandler(nil, "Chưa xác định bản cài iPhone."); return
                }
                replyHandler(try PushBinding.bind(userId: userId, deviceId: deviceId), nil)
            } catch { replyHandler(nil, "Chưa đọc hoặc lưu được đăng ký trong Keychain của iPhone.") }
        case "installation":
            // A backup restored onto another iPhone must not overwrite the original device's row.
            guard let id = UIDevice.current.identifierForVendor else {
                replyHandler(nil, "iPhone chưa xác định được thiết bị."); return
            }
            replyHandler(id.uuidString.lowercased(), nil)
        case "permission":
            center.getNotificationSettings { settings in
                let value: String
                switch settings.authorizationStatus {
                case .authorized, .provisional, .ephemeral: value = "granted"
                case .denied: value = "denied"
                default: value = "default"
                }
                DispatchQueue.main.async { replyHandler(value, nil) }
            }
        case "optedIn": replyHandler(UserDefaults.standard.bool(forKey: "crm.pushOptIn"), nil)
        case "request":
            let generation = app.optInGeneration
            center.requestAuthorization(options: [.alert, .badge, .sound]) { granted, error in
                DispatchQueue.main.async {
                    guard generation == app.optInGeneration else { replyHandler(nil, "Đã tắt đăng ký nhận thông báo."); return }
                    if error == nil { UserDefaults.standard.set(granted, forKey: "crm.pushOptIn") }
                    replyHandler(granted ? "granted" : "denied", error?.localizedDescription)
                }
            }
        case "register":
            if UserDefaults.standard.bool(forKey: "crm.pushOptIn") { app.register(reply: replyHandler) }
            else { replyHandler(nil, "Thông báo đã tắt trên iPhone.") }
        case "unregister": app.unregister(); replyHandler(true, nil)
        case "suspend": app.unregister(suspendOnly: true); replyHandler(true, nil)
        case "tap": replyHandler(app.pendingTap() ?? [:], nil)
        case "ack": app.acknowledgeTap(request["id"] ?? ""); replyHandler(true, nil)
        default: replyHandler(nil, "Thao tác không hợp lệ.")
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // Same white as the site's theme-color, so the status bar strip blends into the page header.
        view.backgroundColor = .white
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.allowsLinkPreview = true
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor), web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            // Run to the screen edge like the installed web app; pages pad with env(safe-area-inset-bottom).
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        let message = UILabel()
        message.text = "Chưa kết nối được iHomeCRM"
        message.textAlignment = .center
        let retry = UIButton(type: .system)
        retry.setTitle("Thử lại", for: .normal)
        retry.addTarget(self, action: #selector(reloadPage), for: .touchUpInside)
        errorView.axis = .vertical
        errorView.spacing = 12
        errorView.addArrangedSubview(message)
        errorView.addArrangedSubview(retry)
        errorView.isHidden = true
        for overlay in [errorView, progress] {
            overlay.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(overlay)
            NSLayoutConstraint.activate([overlay.centerXAnchor.constraint(equalTo: view.centerXAnchor),
                                         overlay.centerYAnchor.constraint(equalTo: view.centerYAnchor)])
        }
        progress.hidesWhenStopped = true
        if !popup { reloadPage() }
    }

    @objc private func reloadPage() {
        errorView.isHidden = true
        web.load(URLRequest(url: web.url ?? Self.home))
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        errorView.isHidden = true
        progress.startAnimating()
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { progress.stopAnimating() }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { showError(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { showError(error) }
    private func showError(_ error: Error) {
        progress.stopAnimating()
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        // WebKit cancels a provisional load when the navigation delegate opens Safari or a download.
        if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return }
        errorView.isHidden = false
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reloadPage() }

    func showAttendance(code: String = "") {
        guard presentedViewController == nil else { return }
        present(UIHostingController(rootView: AttendancePanel(code: code)), animated: true)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.scheme?.lowercased() == "ihomediemdanh" {
            decisionHandler(.cancel)
            let origin = action.sourceFrame.securityOrigin
            guard action.sourceFrame.isMainFrame, action.navigationType == .linkActivated,
                  origin.protocol == "https", origin.host == Self.home.host, origin.port == 0 || origin.port == 443 else { return }
            if url.host == "settings" { showAttendance() }
            if url.host == "pair", let code = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                .queryItems?.first(where: { $0.name == "c" })?.value { showAttendance(code: code) }
            return
        }
        if action.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        if action.shouldPerformDownload { decisionHandler(.download); return }
        let scheme = url.scheme?.lowercased()
        if (scheme == "https" && url.host == Self.home.host) || scheme == "about" || scheme == "blob" {
            decisionHandler(.allow); return
        }
        decisionHandler(.cancel)
        if ["tel", "mailto", "sms"].contains(scheme ?? "") { UIApplication.shared.open(url); return }
        if scheme == "https" || scheme == "http" { present(SFSafariViewController(url: url), animated: true) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        decisionHandler(!response.canShowMIMEType || disposition.lowercased().hasPrefix("attachment") ? .download : .allow)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard action.targetFrame == nil else { return nil }
        let child = Browser(configuration: configuration, popup: true)
        let nav = UINavigationController(rootViewController: child)
        child.navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak nav] _ in nav?.dismiss(animated: true) })
        present(nav, animated: true)
        child.loadViewIfNeeded()
        return child.web
    }
    func webViewDidClose(_ webView: WKWebView) { if popup { dismiss(animated: true) } }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Hủy", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let name = (suggestedFilename as NSString).lastPathComponent
            let url = dir.appendingPathComponent(["", ".", ".."].contains(name) ? "Tai-lieu" : name)
            fileDestinations[ObjectIdentifier(download)] = url
            completionHandler(url)
        } catch { completionHandler(nil) }
    }
    func downloadDidFinish(_ download: WKDownload) {
        guard let url = fileDestinations.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = view
        share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        present(share, animated: true)
    }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let url = fileDestinations.removeValue(forKey: ObjectIdentifier(download)) { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
    }
}
