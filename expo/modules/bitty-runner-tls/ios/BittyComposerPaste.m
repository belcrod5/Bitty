#import <React/RCTEventEmitter.h>
#import <React/UIView+React.h>
#import <ImageIO/ImageIO.h>
#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import "BittyComposerStaging.h"

// RN Core is prebuilt in the standard app. Keep this opt-in interception in our
// compiled module rather than patching a source file that the app never links.
@interface BittyComposerPaste : RCTEventEmitter
@property(nonatomic, assign) BOOL observing;
@property(nonatomic, assign) NSUInteger activePasteCount;
@property(nonatomic, strong) NSMutableSet<NSString *> *stagedImages;
- (void)discardStagedImage:(NSString *)uri;
- (void)deliverImageEvent:(NSDictionary *)event;
@end

static __weak BittyComposerPaste *imagePasteEmitter;
static void (*originalPaste)(id, SEL, id);
static BOOL (*originalCanPerformAction)(id, SEL, SEL, id);

static NSString *composerInputId(UITextView *input) {
  for (UIView *view = input; view; view = view.superview) {
    NSString *identifier = [view respondsToSelector:NSSelectorFromString(@"nativeId")]
        ? [view valueForKey:@"nativeId"] : view.nativeID;
    if ([identifier hasPrefix:@"bitty-composer-image-paste:"]) return identifier;
  }
  return nil;
}

static BOOL acceptsImagePaste(UITextView *input) {
  return imagePasteEmitter.observing && input.editable && !input.markedTextRange
      && composerInputId(input) && UIPasteboard.generalPasteboard.hasImages;
}

static BOOL composerCanPerformAction(UITextView *input, SEL selector, SEL action, id sender) {
  // Ask RN first so contextMenuHidden and its normal restrictions still apply.
  BOOL original = originalCanPerformAction(input, selector, action, sender);
  if (action != @selector(paste:) || !acceptsImagePaste(input)) return original;
  return original || ![[input valueForKey:@"contextMenuHidden"] boolValue];
}

static void composerPaste(UITextView *input, SEL selector, id sender) {
  if (!acceptsImagePaste(input)) { originalPaste(input, selector, sender); return; }
  NSString *inputId = composerInputId(input);
  NSURL *documents = [NSFileManager.defaultManager URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject;
  NSURL *stagingDirectory = [documents URLByAppendingPathComponent:@"chat-media-staging" isDirectory:YES];
  NSUInteger retained = BittyPruneComposerStaging(stagingDirectory);
  if (imagePasteEmitter.activePasteCount >= 2 || retained + imagePasteEmitter.activePasteCount >= 8) {
    [imagePasteEmitter deliverImageEvent:@{@"inputId": inputId, @"error": @"前の画像の取り込みを待ってください。"}];
    return;
  }
  imagePasteEmitter.activePasteCount += 1;
  UIPasteboard *pasteboard = UIPasteboard.generalPasteboard;
  NSData *rawData = [pasteboard dataForPasteboardType:@"public.png"];
  NSString *rawMime = @"image/png";
  if (!rawData) { rawData = [pasteboard dataForPasteboardType:@"public.jpeg"]; rawMime = @"image/jpeg"; }
  UIImage *fallback = rawData ? nil : pasteboard.image;
  // Check the lazy UIImage's dimensions before encoding a clipboard format such
  // as TIFF; PNG encoding and ImageIO validation run off the UI thread.
  double fallbackWidth = fallback.size.width * fallback.scale;
  double fallbackHeight = fallback.size.height * fallback.scale;
  BOOL fallbackAllowed = fallback && fallbackWidth > 0 && fallbackHeight > 0
      && fallbackWidth <= 16384 && fallbackHeight <= 16384 && fallbackWidth * fallbackHeight <= 40000000;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSMutableDictionary *event = [@{@"inputId": inputId} mutableCopy];
    NSData *data = rawData ?: (fallbackAllowed ? UIImagePNGRepresentation(fallback) : nil);
    NSString *mimeType = rawData ? rawMime : @"image/png";
    CGImageSourceRef source = data && data.length <= 25 * 1024 * 1024
        ? CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL) : NULL;
    NSDictionary *properties = source ? CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL)) : nil;
    if (source) CFRelease(source);
    NSNumber *width = properties[(NSString *)kCGImagePropertyPixelWidth];
    NSNumber *height = properties[(NSString *)kCGImagePropertyPixelHeight];
    double pixelWidth = rawData ? width.doubleValue : fallbackWidth;
    double pixelHeight = rawData ? height.doubleValue : fallbackHeight;
    if (pixelWidth > 16384 || pixelHeight > 16384) {
      event[@"error"] = [NSString stringWithFormat:@"画像の縦横は16384px以下にしてください（現在 %.0f×%.0fpx）。", pixelWidth, pixelHeight];
    } else if (pixelWidth * pixelHeight > 40000000) {
      event[@"error"] = [NSString stringWithFormat:@"画像は4000万画素以下にしてください（現在 %.0f×%.0fpx）。", pixelWidth, pixelHeight];
    } else if (data.length > 25 * 1024 * 1024) {
      event[@"error"] = [NSString stringWithFormat:@"画像は25MB以下にしてください（現在 %.1fMB）。", data.length / (1024.0 * 1024.0)];
    } else if (!data.length) {
      event[@"error"] = @"クリップボードの画像を読み込めませんでした。もう一度コピーしてください。";
    } else if (!width || !height || width.doubleValue <= 0 || height.doubleValue <= 0) {
      event[@"error"] = @"画像形式を読み込めませんでした。PNG・JPEG画像をお試しください。";
    } else {
      NSError *error = nil;
      NSURL *directory = stagingDirectory;
      [NSFileManager.defaultManager createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:&error];
      NSURL *file = [directory URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
      if (!error) [data writeToURL:file options:NSDataWritingAtomic error:&error];
      if (error) event[@"error"] = @"画像の一時保存に失敗しました。";
      else [event addEntriesFromDictionary:@{@"uri": file.absoluteString, @"mimeType": mimeType,
          @"size": @(data.length), @"width": width, @"height": height}];
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      if (imagePasteEmitter.activePasteCount > 0) imagePasteEmitter.activePasteCount -= 1;
      [imagePasteEmitter deliverImageEvent:event];
      if (!imagePasteEmitter.observing && event[@"uri"]) {
        [NSFileManager.defaultManager removeItemAtURL:[NSURL URLWithString:event[@"uri"]] error:nil];
      }
    });
  });
}

@implementation BittyComposerPaste
RCT_EXPORT_MODULE()
+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
- (instancetype)init {
  if ((self = [super init])) _stagedImages = [NSMutableSet new];
  return self;
}
- (NSDictionary *)constantsToExport { return @{@"available": @(NSClassFromString(@"RCTUITextView") != Nil)}; }
- (NSArray<NSString *> *)supportedEvents { return @[@"BittyComposerImagePaste"]; }
- (void)startObserving {
  imagePasteEmitter = self;
  self.observing = YES;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    Class input = NSClassFromString(@"RCTUITextView");
    Method paste = class_getInstanceMethod(input, @selector(paste:));
    Method canPerform = class_getInstanceMethod(input, @selector(canPerformAction:withSender:));
    if (!input || !paste || !canPerform) return;
    originalPaste = (void (*)(id, SEL, id))method_getImplementation(paste);
    originalCanPerformAction = (BOOL (*)(id, SEL, SEL, id))method_getImplementation(canPerform);
    class_replaceMethod(input, @selector(paste:), (IMP)composerPaste, method_getTypeEncoding(paste));
    class_replaceMethod(input, @selector(canPerformAction:withSender:), (IMP)composerCanPerformAction, method_getTypeEncoding(canPerform));
  });
}
- (void)stopObserving { self.observing = NO; }
- (void)discardStagedImage:(NSString *)uri {
  if (![self.stagedImages containsObject:uri]) return;
  [self.stagedImages removeObject:uri];
  [NSFileManager.defaultManager removeItemAtURL:[NSURL URLWithString:uri] error:nil];
}
RCT_EXPORT_METHOD(releaseStagedImage:(NSString *)uri) {
  dispatch_async(dispatch_get_main_queue(), ^{ [self discardStagedImage:uri]; });
}
- (void)deliverImageEvent:(NSDictionary *)event {
  if (!self.observing) return;
  NSString *uri = event[@"uri"];
  if (uri) {
    [self.stagedImages addObject:uri];
    __weak BittyComposerPaste *weakSelf = self;
    // An input that unmounts before receiving its event never acknowledges it.
    // At most eight unacknowledged native staging files can exist at a time.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
      [weakSelf discardStagedImage:uri];
    });
  }
  [self sendEventWithName:@"BittyComposerImagePaste" body:event];
}
@end
