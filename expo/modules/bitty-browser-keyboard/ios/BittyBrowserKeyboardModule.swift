import ExpoModulesCore
import UIKit
import Security

public class BittyBrowserKeyboardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BittyBrowserKeyboard")
    View(BittyBrowserKeyboardView.self) {
      Events("onInput")
      Prop("focusRevision") { (view: BittyBrowserKeyboardView, revision: String?) in view.nextRevision = revision }
      Prop("keyboardOpen") { (view: BittyBrowserKeyboardView, open: Bool) in view.keyboardOpen = open }
      Prop("kind") { (view: BittyBrowserKeyboardView, kind: String) in view.kind = kind }
      Prop("foregroundColor") { (view: BittyBrowserKeyboardView, color: UIColor) in view.foregroundColor = color }
      OnViewDidUpdateProps { (view: BittyBrowserKeyboardView) in view.updateFocus() }
    }
    View(CardPINView.self) {
      Events("onSealed", "onPINReady")
      Prop("pinKey") { (view: CardPINView, key: String) in view.configure(key) }
    }
  }
}

// Only ciphertext and an empty readiness event leave this view. No text field or JS draft.
final class CardPINView: ExpoView {
  let onSealed = EventDispatcher()
  let onPINReady = EventDispatcher()
  private var reportedReady = false
  private var publicKey: SecKey?
  private var configured = false
  private var digits = Data()
  private let maskedDigits = UILabel()
  private let submit = UIButton(type: .system)
  private let rows = UIStackView()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .systemBackground
    rows.axis = .vertical
    rows.distribution = .fillEqually
    rows.spacing = 6
    addSubview(rows)
    maskedDigits.font = .monospacedDigitSystemFont(ofSize: 22, weight: .medium)
    maskedDigits.textAlignment = .center
    rows.addArrangedSubview(maskedDigits)
    for keys in [["1","2","3"], ["4","5","6"], ["7","8","9"], ["削除","0",""]] {
      let row = UIStackView()
      row.spacing = 6
      row.distribution = .fillEqually
      for key in keys {
        let button = UIButton(type: .system)
        button.configuration = .tinted()
        button.setTitle(key, for: .normal)
        button.isEnabled = !key.isEmpty
        button.alpha = key.isEmpty ? 0 : 1
        button.addAction(UIAction { [weak self] _ in self?.press(key) }, for: .touchUpInside)
        row.addArrangedSubview(button)
      }
      rows.addArrangedSubview(row)
    }
    submit.configuration = .filled()
    submit.setTitle("承認して送信", for: .normal)
    submit.addAction(UIAction { [weak self] _ in self?.send() }, for: .touchUpInside)
    rows.addArrangedSubview(submit)
    NotificationCenter.default.addObserver(self, selector: #selector(discard),
                                           name: UIApplication.willResignActiveNotification, object: nil)
    refresh()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    rows.frame = bounds
    if !reportedReady, publicKey != nil, window != nil, !bounds.isEmpty {
      reportedReady = true
      onPINReady()
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { discard() } else { setNeedsLayout() }
  }

  func configure(_ encoded: String) {
    guard !configured else { return }
    configured = true
    let attrs = [kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeyClass: kSecAttrKeyClassPublic] as CFDictionary
    guard let data = Data(base64Encoded: encoded), data.count == 65,
          let key = SecKeyCreateWithData(data as CFData, attrs, nil) else { onSealed(["sealed": ""]); return }
    publicKey = key
    refresh()
    setNeedsLayout()
  }

  private func refresh() {
    maskedDigits.text = String(repeating: "●", count: digits.count) + String(repeating: "○", count: max(0, 6 - digits.count))
    maskedDigits.accessibilityLabel = "\(digits.count)桁入力済み"
    submit.isEnabled = publicKey != nil && (6...16).contains(digits.count)
    rows.isUserInteractionEnabled = publicKey != nil
  }

  private func press(_ key: String) {
    guard publicKey != nil, window != nil, UIApplication.shared.applicationState == .active else { return }
    if key == "削除" {
      if !digits.isEmpty { digits.removeLast() }
    } else if let digit = key.utf8.first, digits.count < 16 { digits.append(digit) }
    refresh()
  }

  @objc private func discard() {
    publicKey = nil
    digits.resetBytes(in: digits.indices)
    digits.removeAll()
    refresh()
  }

  private func send() {
    guard let key = publicKey, (6...16).contains(digits.count), window != nil,
          UIApplication.shared.applicationState == .active else { return }
    let data = SecKeyCreateEncryptedData(key, .eciesEncryptionStandardX963SHA256AESGCM, digits as CFData, nil) as Data?
    discard()
    onSealed(["sealed": data?.base64EncodedString() ?? ""])
  }
}

// UIKit owns marked text until the IME commits it. JavaScript receives no draft or composition buffer.
final class BrowserKeyboardTextView: UITextView {
  var committed: (() -> Void)?
  var emptyBackspace: (() -> Void)?

  override func unmarkText() {
    super.unmarkText()
    committed?()
  }

  override func deleteBackward() {
    if markedTextRange == nil && text.isEmpty {
      emptyBackspace?()
    } else {
      super.deleteBackward()
    }
  }
}

// The IME draft stays in UIKit and is visible only above the user's keyboard.
final class BrowserCompositionPreview: UIInputView {
  private let label = UILabel()

  init() {
    super.init(frame: .zero, inputViewStyle: .keyboard)
    allowsSelfSizing = true
    autoresizingMask = .flexibleHeight
    clipsToBounds = true
    isUserInteractionEnabled = false
    backgroundColor = .secondarySystemBackground
    label.font = .systemFont(ofSize: 17)
    label.textColor = .label
    label.lineBreakMode = .byTruncatingHead
    addSubview(label)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override var intrinsicContentSize: CGSize {
    CGSize(width: UIView.noIntrinsicMetric, height: label.text?.isEmpty == false ? ceil(label.font.lineHeight) + 16 : 0)
  }

  override func systemLayoutSizeFitting(_ targetSize: CGSize) -> CGSize {
    CGSize(width: targetSize.width, height: intrinsicContentSize.height)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let left = safeAreaInsets.left + 20
    let right = safeAreaInsets.right + 20
    label.frame = CGRect(x: left, y: 8, width: max(0, bounds.width - left - right), height: max(0, bounds.height - 16))
  }

  func show(_ text: String?) {
    guard label.text != text else { return }
    label.text = text
    invalidateIntrinsicContentSize()
    setNeedsLayout()
  }
}

final class BittyBrowserKeyboardView: ExpoView, UITextViewDelegate {
  let onInput = EventDispatcher()
  var nextRevision: String?
  var keyboardOpen = false
  var kind = "text"
  var foregroundColor = UIColor.systemBlue
  var readPasteboard = { UIPasteboard.general.itemProviders }
  var applicationState = { UIApplication.shared.applicationState }
  private var revision: String?
  private var resetting = false
  private let input = BrowserKeyboardTextView()
  private let compositionPreview = BrowserCompositionPreview()
  private var pendingPaste: UUID?
  private var pendingPasteText: String?
  private var lifecycleObservers = [NSObjectProtocol]()
  private let pasteButton = UIButton(type: .system)

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    input.delegate = self
    input.isUserInteractionEnabled = false
    input.alpha = 0.01
    input.backgroundColor = .clear
    input.textColor = .clear
    input.tintColor = .clear
    input.font = .systemFont(ofSize: 1)
    input.autocorrectionType = .no
    input.spellCheckingType = .no
    input.autocapitalizationType = .none
    input.smartQuotesType = .no
    input.smartDashesType = .no
    input.smartInsertDeleteType = .no
    input.isScrollEnabled = false
    input.accessibilityElementsHidden = true
    input.inputAccessoryView = compositionPreview
    pasteButton.setImage(UIImage(systemName: "clipboard", withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .medium)), for: .normal)
    pasteButton.accessibilityLabel = "ペースト"
    pasteButton.addTarget(self, action: #selector(pasteFromClipboard), for: .touchUpInside)
    pasteButton.isEnabled = false
    addSubview(pasteButton)
    input.committed = { [weak self] in self?.sendCommittedText() }
    input.emptyBackspace = { [weak self] in self?.sendKey("Backspace") }
    addSubview(input)
    lifecycleObservers = [
      NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.revision = nil
        self?.discard()
      },
      NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
        // Let React Native publish its active AppState before delivering the input event.
        DispatchQueue.main.async { self?.finishPaste() }
      }
    ]
  }

  deinit { lifecycleObservers.forEach(NotificationCenter.default.removeObserver) }

  override func layoutSubviews() {
    super.layoutSubviews()
    input.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
    pasteButton.frame = bounds
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { revision = nil; discard() } else { updateFocus() }
  }

  func updateFocus() {
    pasteButton.tintColor = foregroundColor
    if nextRevision != revision {
      // Invalidate the token before resigning: UIKit may finalize marked text while losing focus.
      revision = nil
      discard()
      if let nextRevision, window != nil, applicationState() != .background { revision = nextRevision }
    }
    pasteButton.isEnabled = revision != nil && nextRevision == revision && pendingPaste == nil
    guard revision != nil else { return }
    switch kind {
    case "email": input.keyboardType = .emailAddress
    case "url": input.keyboardType = .URL
    case "tel": input.keyboardType = .phonePad
    case "number": input.keyboardType = .numbersAndPunctuation
    default: input.keyboardType = .default
    }
    input.isSecureTextEntry = kind == "password"
    if keyboardOpen { input.becomeFirstResponder() }
    else if input.isFirstResponder {
      resetting = true
      input.resignFirstResponder()
      input.text = ""
      compositionPreview.show(nil)
      resetting = false
    }
  }

  private func discard() {
    pendingPaste = nil
    pendingPasteText = nil
    pasteButton.isEnabled = false
    resetting = true
    compositionPreview.show(nil)
    input.resignFirstResponder()
    input.text = ""
    resetting = false
  }

  @objc private func pasteFromClipboard() {
    guard let revision, nextRevision == revision, window != nil, applicationState() == .active, pendingPaste == nil else { return }
    let pasteID = UUID()
    pendingPaste = pasteID
    pasteButton.isEnabled = false
    let providers = readPasteboard().filter { $0.canLoadObject(ofClass: NSString.self) }
    guard pendingPaste == pasteID, self.revision == revision, window != nil, applicationState() != .background else {
      if pendingPaste == pasteID { pendingPaste = nil }
      return
    }
    let loading = DispatchGroup()
    var fragments = [String?](repeating: nil, count: providers.count)
    for (index, provider) in providers.enumerated() {
      loading.enter()
      provider.loadObject(ofClass: NSString.self) { value, _ in
        DispatchQueue.main.async {
          fragments[index] = value as? String
          loading.leave()
        }
      }
    }
    loading.notify(queue: .main) { [weak self] in
      guard let self, self.pendingPaste == pasteID else { return }
      guard self.revision == revision, self.nextRevision == revision, self.window != nil, self.applicationState() != .background else { self.discard(); return }
      self.pendingPasteText = fragments.compactMap { $0 }.joined(separator: "\n")
      self.finishPaste()
    }
  }

  private func finishPaste() {
    guard applicationState() == .active, window != nil,
      let revision, nextRevision == revision, let text = pendingPasteText else { return }
    pendingPaste = nil
    pendingPasteText = nil
    pasteButton.isEnabled = true
    guard !text.isEmpty else { return }
    input.unmarkText()
    input.insertText(text)
    sendCommittedText()
  }

  private func sendKey(_ key: String) {
    guard !resetting, let revision, applicationState() == .active else { return }
    onInput(["focusRevision": revision, "key": key])
  }

  private func sendCommittedText() {
    updateCompositionPreview()
    guard !resetting, let revision, applicationState() == .active, input.markedTextRange == nil, !input.text.isEmpty else { return }
    let text = input.text ?? ""
    resetting = true
    input.text = ""
    resetting = false
    // Bound every event without splitting a surrogate pair or composed character sequence.
    var chunk = ""
    for character in text {
      if chunk.utf16.count + String(character).utf16.count > 4096 {
        if !chunk.isEmpty { onInput(["focusRevision": revision, "text": chunk]) }
        chunk = ""
      }
      if String(character).utf16.count <= 4096 { chunk.append(character) }
    }
    if !chunk.isEmpty { onInput(["focusRevision": revision, "text": chunk]) }
  }

  private func updateCompositionPreview() {
    guard !resetting, revision != nil, let range = input.markedTextRange,
      let text = input.text(in: range), !text.isEmpty else {
      compositionPreview.show(nil)
      return
    }
    compositionPreview.show(input.isSecureTextEntry ? String(repeating: "•", count: text.count) : text)
  }

  func textViewDidChange(_ textView: UITextView) { sendCommittedText() }

  func textViewDidChangeSelection(_ textView: UITextView) { updateCompositionPreview() }

  func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
    if text == "\n" && textView.markedTextRange == nil {
      sendKey("Enter")
      return false
    }
    return true
  }
}
