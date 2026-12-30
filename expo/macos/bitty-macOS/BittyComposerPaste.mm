#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <fcntl.h>
#import <unistd.h>
#import <sys/stat.h>
#import <errno.h>
#import "../../modules/bitty-runner-tls/ios/BittyComposerImage.h"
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

RCT_REMAP_METHOD(pickImages,
    pickImagesWithLimit:(NSInteger)limit
    resolver:(RCTPromiseResolveBlock)resolve
    rejecter:(RCTPromiseRejectBlock)reject) {
  NSOpenPanel *panel = [NSOpenPanel openPanel];
  panel.allowedContentTypes = @[UTTypeImage];
  panel.canChooseDirectories = NO;
  panel.allowsMultipleSelection = limit > 1;
  [panel beginWithCompletionHandler:^(NSModalResponse response) {
    if (response != NSModalResponseOK) {
      resolve(@[]);
    } else if (panel.URLs.count > limit) {
      reject(@"too_many_images", [NSString stringWithFormat:@"あと%ld枚まで選択できます。", (long)limit], nil);
    } else {
      resolve([panel.URLs valueForKey:@"absoluteString"]);
    }
  }];
}

RCT_REMAP_METHOD(stageImage,
    stageImage:(NSString *)marker
    resolver:(RCTPromiseResolveBlock)resolve
    rejecter:(RCTPromiseRejectBlock)reject) {
  NSString *prefix = @"bitty-clipboard-image:";
  BOOL clipboardImage = [marker hasPrefix:prefix];
  NSURL *fileURL = clipboardImage ? nil : [marker hasPrefix:@"/"] ? [NSURL fileURLWithPath:marker] : [NSURL URLWithString:marker];
  long long changeCount = 0;
  if (clipboardImage) {
    NSScanner *scanner = marker.length <= 64 ? [NSScanner scannerWithString:[marker substringFromIndex:prefix.length]] : nil;
    if (![scanner scanLongLong:&changeCount] || !scanner.isAtEnd || changeCount < 0) {
      reject(@"invalid_image", @"クリップボードの画像を読み込めませんでした。もう一度コピーしてください。", nil);
      return;
    }
  } else if (!fileURL.isFileURL || (fileURL.host.length && ![fileURL.host isEqualToString:@"localhost"])) {
    reject(@"invalid_image", @"画像ファイルを読み込めませんでした。もう一度コピーしてください。", nil);
    return;
  }
  @synchronized (self) {
    if (self.activeCount >= 2 || self.activeCount + self.stagedImages.count >= 8) {
      reject(@"paste_busy", @"前の画像の取り込みを待ってください。", nil);
      return;
    }
    self.activeCount += 1;
  }
  NSData *clipboardData = nil;
  if (clipboardImage) {
    // Keep the snapshot and its change-count validation on the main queue.
    NSPasteboard *pasteboard = NSPasteboard.generalPasteboard;
    NSString *type = [pasteboard availableTypeFromArray:@[NSPasteboardTypePNG, NSPasteboardTypeTIFF]];
    clipboardData = pasteboard.changeCount == changeCount && type ? [pasteboard dataForType:type] : nil;
    if (pasteboard.changeCount != changeCount || !type) {
      @synchronized (self) { self.activeCount -= 1; }
      reject(@"clipboard_changed", @"クリップボードが変わりました。画像をもう一度貼り付けてください。", nil);
      return;
    }
  }
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    @try { @autoreleasepool {
      NSData *data = clipboardData;
      if (fileURL) {
        int descriptor = open(fileURL.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
        struct stat info;
        BOOL regular = descriptor >= 0 && fstat(descriptor, &info) == 0 && S_ISREG(info.st_mode);
        if (!regular || info.st_size <= 0 || info.st_size > BittyComposerMaxSourceBytes) {
          if (descriptor >= 0) close(descriptor);
          reject(@"invalid_image", @"元画像は256MB以下の通常の画像ファイルを指定してください。", nil);
          return;
        }
        NSMutableData *contents = [NSMutableData new];
        unsigned char buffer[64 * 1024];
        BOOL failed = NO;
        for (;;) {
          ssize_t count = read(descriptor, buffer, sizeof(buffer));
          if (count < 0 && errno == EINTR) continue;
          if (count < 0 || (count > 0 && contents.length + count > BittyComposerMaxSourceBytes)) { failed = YES; break; }
          if (!count) break;
          [contents appendBytes:buffer length:count];
        }
        close(descriptor);
        if (failed) {
          reject(@"invalid_image", @"元画像を読み込めないか、256MBを超えています。", nil);
          return;
        }
        data = contents;
      }
      NSString *failure = nil;
      NSDictionary *normalized = BittyNormalizeComposerImage(data, &failure);
      if (!normalized) { reject(@"invalid_image", failure, nil); return; }
      NSData *output = normalized[@"data"];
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
        resolve(@{@"uri": file.absoluteString, @"mimeType": normalized[@"mimeType"], @"size": @(output.length),
            @"width": normalized[@"width"], @"height": normalized[@"height"]});
      }
    } } @finally { @synchronized (self) { self.activeCount -= 1; } }
  });
}
@end
