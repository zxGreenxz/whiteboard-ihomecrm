import UIKit
import Capacitor

private final class TestProjectViewController: CAPBridgeViewController {
    override func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = super.instanceDescriptor()
        let root = descriptor.appLocation
        let hasGreenx = FileManager.default.fileExists(atPath: root.appendingPathComponent("greenx/index.html").path)
        let selection = UserDefaults.standard.string(forKey: "CrmTestProject") ?? (hasGreenx ? "greenx" : "free")
        // Use different WebKit origins so cached rows, drafts and sessions stay with their project.
        let target = selection == "free" ? "free" : "greenx"
        descriptor.appLocation = root.appendingPathComponent(target, isDirectory: true)
        descriptor.urlHostname = target == "free" ? "localhost" : "greenx.localhost"
        return descriptor
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        let selected = UserDefaults.standard.string(forKey: "CrmTestProject")
        if selected == "greenx" && Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "public/greenx") == nil {
            let unavailable = UIViewController()
            unavailable.view.backgroundColor = .systemBackground
            let message = UILabel()
            message.numberOfLines = 0
            message.textAlignment = .center
            message.text = "Bản này chưa có Greenx Pro. Chọn iHome CRM Free trong Cài đặt rồi mở lại ứng dụng."
            message.translatesAutoresizingMaskIntoConstraints = false
            unavailable.view.addSubview(message)
            NSLayoutConstraint.activate([
                message.leadingAnchor.constraint(equalTo: unavailable.view.layoutMarginsGuide.leadingAnchor),
                message.trailingAnchor.constraint(equalTo: unavailable.view.layoutMarginsGuide.trailingAnchor),
                message.centerYAnchor.constraint(equalTo: unavailable.view.centerYAnchor)
            ])
            window?.rootViewController = unavailable
        } else {
            let container = UIViewController()
            container.view.backgroundColor = .systemBackground
            let crm = TestProjectViewController()
            container.addChild(crm)
            container.view.addSubview(crm.view)
            crm.view.translatesAutoresizingMaskIntoConstraints = false
            let safeArea = container.view.safeAreaLayoutGuide
            NSLayoutConstraint.activate([
                crm.view.topAnchor.constraint(equalTo: safeArea.topAnchor),
                crm.view.bottomAnchor.constraint(equalTo: safeArea.bottomAnchor),
                crm.view.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor),
                crm.view.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor)
            ])
            crm.didMove(toParent: container)
            window?.rootViewController = container
        }
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
