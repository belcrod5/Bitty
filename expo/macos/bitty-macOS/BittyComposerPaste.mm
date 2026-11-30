#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <React/RCTBridgeModule.h>
#import "../../modules/bitty-runner-tls/ios/BittyComposerStaging.h"

// macOS TextInput delivers clipboard pixels as a data URI. Normalize only that
// transient representation to a file before it can enter a composer draft.
@interface BittyComposerPasteMac : NSObject <RCTBridgeModule>
@property(nonatomic) NSUInteger activeCount;
@property(nonatomic, strong) NSMutableSet<NSString *> *stagedImages;
- (void)discardStagedImage:(NSString *)uri;
@end
@implementation BittyComposerPasteMac
RCT_EXPORT_MODULE(BittyComposerPaste)
+ (BOOL)requiresMainQueueSetup { return NO; }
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
    stageImage:(NSString *)uri
    mimeType:(NSString *)mimeType
    resolver:(RCTPromiseResolveBlock)resolve
    rejecter:(RCTPromiseRejectBlock)reject) {
  NSRange separator = [uri rangeOfString:@";base64,"];
  if (![uri hasPrefix:@"data:image/"] || separator.location == NSNotFound || uri.length > 35 * 1024 * 1024) {
    reject(@"invalid_image", @"画像は25MB以下にしてください。", nil);
    return;
  }
  @synchronized (self) {
    if (self.activeCount >= 2 || self.activeCount + self.stagedImages.count >= 8) {
      reject(@"paste_busy", @"前の画像の取り込みを待ってください。", nil);
      return;
    }
    self.activeCount += 1;
  }
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @try { @autoreleasepool {
      NSData *data = [[NSData alloc] initWithBase64EncodedString:[uri substringFromIndex:NSMaxRange(separator)] options:0];
      CGImageSourceRef source = data && data.length <= 25 * 1024 * 1024 ? CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL) : NULL;
      NSDictionary *properties = source ? CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL)) : nil;
      if (source) CFRelease(source);
      double width = [properties[(NSString *)kCGImagePropertyPixelWidth] doubleValue];
      double height = [properties[(NSString *)kCGImagePropertyPixelHeight] doubleValue];
      if (!data.length || width <= 0 || height <= 0 || width > 16384 || height > 16384 || width * height > 40000000) {
        reject(@"invalid_image", @"画像は25MB・4000万画素以下にしてください。", nil);
        return;
      }
      NSString *format = mimeType;
      if ([mimeType isEqualToString:@"image/tiff"]) {
        NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithData:data];
        data = [image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        format = @"image/png";
      }
      if (!data.length || data.length > 25 * 1024 * 1024) {
        reject(@"invalid_image", @"変換した画像が25MBを超えています。", nil);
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
      if (!error) [data writeToURL:file options:NSDataWritingAtomic error:&error];
      if (error) reject(@"save_failed", @"画像の一時保存に失敗しました。", error);
      else {
        @synchronized (self) { [self.stagedImages addObject:file.absoluteString]; }
        __weak BittyComposerPasteMac *weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
          [weakSelf discardStagedImage:file.absoluteString];
        });
        resolve(@{@"uri": file.absoluteString, @"mimeType": format, @"size": @(data.length), @"width": @(width), @"height": @(height)});
      }
    } } @finally { @synchronized (self) { self.activeCount -= 1; } }
  });
}
@end
