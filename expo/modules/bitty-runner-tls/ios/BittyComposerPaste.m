#import <React/RCTEventEmitter.h>
#import <React/UIView+React.h>
#import "BittyComposerImage.h"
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
- (void)retainStagedImage:(NSString *)uri;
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

// Clipboard and camera ingress both normalize to the same bounded staged file.
static NSDictionary *stageComposerImage(NSData *data, NSURL *directory, NSString **failure) {
  NSDictionary *normalized = BittyNormalizeComposerImage(data, failure);
  if (!normalized) return nil;
  NSError *error = nil;
  [NSFileManager.defaultManager createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:&error];
  NSURL *file = [directory URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
  NSData *output = normalized[@"data"];
  if (!error) [output writeToURL:file options:NSDataWritingAtomic error:&error];
  if (error) { *failure = @"画像の一時保存に失敗しました。"; return nil; }
  return @{@"uri": file.absoluteString, @"mimeType": normalized[@"mimeType"],
      @"size": @(output.length), @"width": normalized[@"width"], @"height": normalized[@"height"]};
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
  NSData *rawData = nil;
  for (NSString *type in @[@"public.png", @"public.jpeg", @"public.heic", @"public.heif", @"org.webmproject.webp", @"public.tiff"]) {
    if ([pasteboard.pasteboardTypes containsObject:type]) {
      rawData = [pasteboard dataForPasteboardType:type];
      if (rawData.length) break;
    }
  }
  if (!rawData.length) rawData = nil;
  UIImage *fallback = rawData ? nil : pasteboard.image;
  double fallbackWidth = fallback.size.width * fallback.scale;
  double fallbackHeight = fallback.size.height * fallback.scale;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ @autoreleasepool {
    NSMutableDictionary *event = [@{@"inputId": inputId} mutableCopy];
    NSString *failure = nil;
    NSData *data = rawData;
    if (!data && fallback) {
      failure = BittyComposerSourceDimensionsError(fallbackWidth, fallbackHeight);
      if (fallback.images.count > 1) failure = @"複数ページの画像は貼り付けできません。静止画を1枚ずつコピーしてください。";
      if (!failure) {
        // UIKit applies UIImage orientation while drawing. Never encode the
        // full-resolution fallback merely to downsample that encoded image.
        double ratio = MIN(1, BittyComposerImageEdge / MAX(fallbackWidth, fallbackHeight));
        CGSize size = CGSizeMake(MAX(1, floor(fallbackWidth * ratio)), MAX(1, floor(fallbackHeight * ratio)));
        UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
        format.scale = 1;
        format.opaque = NO;
        format.preferredRange = UIGraphicsImageRendererFormatRangeStandard;
        UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:size format:format];
        UIImage *image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *context) {
          [fallback drawInRect:CGRectMake(0, 0, size.width, size.height)];
        }];
        data = UIImagePNGRepresentation(image);
      }
    }
    NSDictionary *staged = failure ? nil : stageComposerImage(data, stagingDirectory, &failure);
    if (staged) [event addEntriesFromDictionary:staged];
    else event[@"error"] = failure;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (imagePasteEmitter.activePasteCount > 0) imagePasteEmitter.activePasteCount -= 1;
      [imagePasteEmitter deliverImageEvent:event];
      if (!imagePasteEmitter.observing && event[@"uri"]) {
        [NSFileManager.defaultManager removeItemAtURL:[NSURL URLWithString:event[@"uri"]] error:nil];
      }
    });
  } });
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
- (void)retainStagedImage:(NSString *)uri {
  [self.stagedImages addObject:uri];
  __weak BittyComposerPaste *weakSelf = self;
  // A composer that disappears before its result arrives never acknowledges it.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    [weakSelf discardStagedImage:uri];
  });
}
- (void)deliverImageEvent:(NSDictionary *)event {
  if (!self.observing) return;
  if (event[@"uri"]) [self retainStagedImage:event[@"uri"]];
  [self sendEventWithName:@"BittyComposerImagePaste" body:event];
}
RCT_REMAP_METHOD(stageImage,
    stageImage:(NSString *)uri
    resolver:(RCTPromiseResolveBlock)resolve
    rejecter:(RCTPromiseRejectBlock)reject) {
  NSURL *source = [NSURL URLWithString:uri];
  NSDictionary *attributes = source.isFileURL
      ? [NSFileManager.defaultManager attributesOfItemAtPath:source.path error:nil] : nil;
  if (![attributes[NSFileType] isEqual:NSFileTypeRegular] || ![attributes[NSFileSize] unsignedLongLongValue]
      || [attributes[NSFileSize] unsignedLongLongValue] > BittyComposerMaxSourceBytes) {
    reject(@"invalid_image", @"元画像は256MB以下の通常の画像ファイルを指定してください。", nil);
    return;
  }
  NSURL *documents = [NSFileManager.defaultManager URLsForDirectory:NSDocumentDirectory inDomains:NSUserDomainMask].firstObject;
  NSURL *directory = [documents URLByAppendingPathComponent:@"chat-media-staging" isDirectory:YES];
  if (self.activePasteCount >= 2 || BittyPruneComposerStaging(directory) + self.activePasteCount >= 8) {
    reject(@"paste_busy", @"前の画像の取り込みを待ってください。", nil);
    return;
  }
  self.activePasteCount += 1;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ @autoreleasepool {
    NSString *failure = nil;
    NSData *data = [NSData dataWithContentsOfURL:source options:NSDataReadingMappedIfSafe error:nil];
    NSDictionary *staged = stageComposerImage(data, directory, &failure);
    dispatch_async(dispatch_get_main_queue(), ^{
      self.activePasteCount -= 1;
      if (!staged) reject(@"invalid_image", failure, nil);
      else { [self retainStagedImage:staged[@"uri"]]; resolve(staged); }
    });
  } });
}

@end
