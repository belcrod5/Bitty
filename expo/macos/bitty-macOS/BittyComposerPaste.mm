#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <math.h>
#import <React/RCTBridgeModule.h>
#import "../../modules/bitty-runner-tls/ios/BittyComposerStaging.h"

// The opted-in TextInput sends only the pasteboard change count. Image bytes
// remain native until a normalized file reference can enter the composer.
@interface BittyComposerPasteMac : NSObject <RCTBridgeModule>
@property(nonatomic) NSUInteger activeCount;
@property(nonatomic, strong) NSMutableSet<NSString *> *stagedImages;
- (void)discardStagedImage:(NSString *)uri;
@end
@implementation BittyComposerPasteMac
RCT_EXPORT_MODULE(BittyComposerPaste)
+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
- (instancetype)init { if ((self = [super init])) _stagedImages = [NSMutableSet new]; return self; }
- (void)discardStagedImage:(NSString *)uri {
  @synchronized (self) {
    if (![self.stagedImages containsObject:uri]) return;
    [self.stagedImages removeObject:uri];
  }
  [NSFileManager.defaultManager removeItemAtURL:[NSURL URLWithString:uri] error:nil];
}
RCT_EXPORT_METHOD(releaseStagedImage:(NSString *)uri) { [self discardStagedImage:uri]; }

RCT_REMAP_METHOD(stageImage,
    stageImage:(NSString *)marker
    resolver:(RCTPromiseResolveBlock)resolve
    rejecter:(RCTPromiseRejectBlock)reject) {
  NSString *prefix = @"bitty-clipboard-image:";
  if (![marker hasPrefix:prefix] || marker.length > 64) {
    reject(@"invalid_image", @"画像の貼り付けにはアプリの再ビルドが必要です。", nil);
    return;
  }
  NSScanner *scanner = [NSScanner scannerWithString:[marker substringFromIndex:prefix.length]];
  long long changeCount;
  if (![scanner scanLongLong:&changeCount] || !scanner.isAtEnd || changeCount < 0) {
    reject(@"invalid_image", @"クリップボードの画像を読み込めませんでした。もう一度コピーしてください。", nil);
    return;
  }
  @synchronized (self) {
    if (self.activeCount >= 2 || self.activeCount + self.stagedImages.count >= 8) {
      reject(@"paste_busy", @"前の画像の取り込みを待ってください。", nil);
      return;
    }
    self.activeCount += 1;
  }
  // NSPasteboard data is snapshotted on the main queue, before asynchronous
  // decoding. A newer clipboard must never replace the image the user pasted.
  NSPasteboard *pasteboard = NSPasteboard.generalPasteboard;
  NSString *type = [pasteboard availableTypeFromArray:@[NSPasteboardTypePNG, NSPasteboardTypeTIFF]];
  NSData *data = pasteboard.changeCount == changeCount && type ? [pasteboard dataForType:type] : nil;
  if (pasteboard.changeCount != changeCount || !type) {
    @synchronized (self) { self.activeCount -= 1; }
    reject(@"clipboard_changed", @"クリップボードが変わりました。画像をもう一度貼り付けてください。", nil);
    return;
  }
  BOOL isTiff = [type isEqualToString:NSPasteboardTypeTIFF];
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @try { @autoreleasepool {
      NSData *output = data;
      if (!data.length) {
        reject(@"invalid_image", @"クリップボードの画像を読み込めませんでした。もう一度コピーしてください。", nil);
        return;
      }
      // TIFF is a native clipboard representation, often uncompressed. Bound
      // that handoff separately from the final 25 MiB upload (40 MP RGBA + 1 MiB).
      if (data.length > (isTiff ? 40000000 * 4 + 1024 * 1024 : 25 * 1024 * 1024)) {
        reject(@"image_too_large", [NSString stringWithFormat:isTiff
            ? @"クリップボードの画像データが大きすぎます（現在 %.1fMB）。PNG・JPEGにしてコピーしてください。"
            : @"画像は25MB以下にしてください（現在 %.1fMB）。", data.length / (1024.0 * 1024.0)], nil);
        return;
      }
      CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
      @try {
        NSDictionary *properties = source ? CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL)) : nil;
        double width = [properties[(NSString *)kCGImagePropertyPixelWidth] doubleValue];
        double height = [properties[(NSString *)kCGImagePropertyPixelHeight] doubleValue];
        NSString *actualType = source ? (__bridge NSString *)CGImageSourceGetType(source) : nil;
        if (!isfinite(width) || !isfinite(height) || width <= 0 || height <= 0
            || ![actualType isEqualToString:isTiff ? @"public.tiff" : @"public.png"]) {
          reject(@"invalid_image", @"画像形式を読み込めませんでした。PNG・JPEG画像をお試しください。", nil);
          return;
        }
        if (CGImageSourceGetCount(source) != 1) {
          reject(@"invalid_image", @"複数ページの画像は貼り付けできません。静止画を1枚ずつコピーしてください。", nil);
          return;
        }
        if (width > 16384 || height > 16384) {
          reject(@"image_dimensions_exceeded", [NSString stringWithFormat:@"画像の縦横は16384px以下にしてください（現在 %.0f×%.0fpx）。", width, height], nil);
          return;
        }
        if (width * height > 40000000) {
          reject(@"image_dimensions_exceeded", [NSString stringWithFormat:@"画像は4000万画素以下にしてください（現在 %.0f×%.0fpx）。", width, height], nil);
          return;
        }
        if (isTiff) {
          CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)@{
            (NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
            (NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
            (NSString *)kCGImageSourceThumbnailMaxPixelSize: @(MAX(width, height)),
          });
          NSMutableData *png = [NSMutableData new];
          CGImageDestinationRef destination = image
              ? CGImageDestinationCreateWithData((__bridge CFMutableDataRef)png, CFSTR("public.png"), 1, NULL) : NULL;
          if (destination) CGImageDestinationAddImage(destination, image, NULL);
          BOOL written = destination && CGImageDestinationFinalize(destination);
          if (destination) CFRelease(destination);
          if (image) { width = CGImageGetWidth(image); height = CGImageGetHeight(image); CGImageRelease(image); }
          output = written ? png : nil;
        }
        if (!output.length) {
          reject(@"invalid_image", @"画像をPNGに変換できませんでした。もう一度コピーしてください。", nil);
          return;
        }
        if (output.length > 25 * 1024 * 1024) {
          reject(@"image_too_large", [NSString stringWithFormat:@"変換した画像が25MBを超えています（現在 %.1fMB）。", output.length / (1024.0 * 1024.0)], nil);
          return;
        }
        NSError *error = nil;
        NSURL *support = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
        NSString *bundleId = NSBundle.mainBundle.bundleIdentifier ?: NSProcessInfo.processInfo.processName;
        NSURL *documents = [support URLByAppendingPathComponent:bundleId isDirectory:YES];
        NSURL *directory = [documents URLByAppendingPathComponent:@"chat-media-staging" isDirectory:YES];
        @synchronized (self) {
          if (BittyPruneComposerStaging(directory) + self.activeCount > 8) {
            reject(@"paste_busy", @"前の画像の取り込みを待ってください。", nil);
            return;
          }
        }
        [NSFileManager.defaultManager createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:&error];
        NSURL *file = [directory URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
        if (!error) [output writeToURL:file options:NSDataWritingAtomic error:&error];
        if (error) reject(@"save_failed", @"画像の一時保存に失敗しました。", error);
        else {
          @synchronized (self) { [self.stagedImages addObject:file.absoluteString]; }
          __weak BittyComposerPasteMac *weakSelf = self;
          dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            [weakSelf discardStagedImage:file.absoluteString];
          });
          resolve(@{@"uri": file.absoluteString, @"mimeType": @"image/png", @"size": @(output.length), @"width": @(width), @"height": @(height)});
        }
      } @finally { if (source) CFRelease(source); }
    } } @finally { @synchronized (self) { self.activeCount -= 1; } }
  });
}
@end
