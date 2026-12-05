import UIKit
import WebKit
import SafariServices

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        // The site only has a light theme; keep native chrome (status bar, alerts, pickers) light in Dark Mode too.
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = Browser()
        window.makeKeyAndVisible()
        self.window = window
        return true
    }
}

final class Browser: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private static let home = URL(string: "https://ptcrm.vercel.app/")!
    private let web: WKWebView
    private let popup: Bool
    private var fileDestinations: [ObjectIdentifier: URL] = [:]
    private let errorView = UIStackView()
    private let progress = UIActivityIndicatorView(style: .medium)

    init(configuration: WKWebViewConfiguration = WKWebViewConfiguration(), popup: Bool = false) {
        web = WKWebView(frame: .zero, configuration: configuration)
        self.popup = popup
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:)") }

    override var preferredStatusBarStyle: UIStatusBarStyle { .darkContent }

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

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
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
