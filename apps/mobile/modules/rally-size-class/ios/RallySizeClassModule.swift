import ExpoModulesCore
import UIKit

/// A view that reports the horizontal size class it is given. Placed at the
/// app's root, outside the split view (which narrows its columns' traits),
/// it reports the window's: what UIKit itself uses to collapse a split view.
public class RallySizeClassModule: Module {
  public func definition() -> ModuleDefinition {
    Name("RallySizeClass")

    View(RallySizeClassView.self) {
      Events("onSizeClassChange")
    }
  }
}

final class RallySizeClassView: ExpoView {
  let onSizeClassChange = EventDispatcher()
  private var reported: UIUserInterfaceSizeClass = .unspecified

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    if #available(iOS 17.0, tvOS 17.0, *) {
      registerForTraitChanges([UITraitHorizontalSizeClass.self]) { (view: RallySizeClassView, _: UITraitCollection) in
        view.report()
      }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // A view mounted again reports again: its listener is new.
    reported = .unspecified
    report()
  }

  override func traitCollectionDidChange(_ previous: UITraitCollection?) {
    super.traitCollectionDidChange(previous)
    if #unavailable(iOS 17.0, tvOS 17.0) { report() }
  }

  private func report() {
    guard let window else { return }
    let sizeClass = window.traitCollection.horizontalSizeClass
    guard sizeClass != .unspecified, sizeClass != reported else { return }
    reported = sizeClass
    onSizeClassChange(["horizontal": sizeClass == .regular ? "regular" : "compact"])
  }
}
