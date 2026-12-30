#!/usr/bin/env python3
"""Exercise production paste interception with fixture UI and real ImageIO/files."""
from pathlib import Path
import tempfile, subprocess
repo = Path(__file__).resolve().parents[3]
with tempfile.TemporaryDirectory(prefix='bitty-paste-harness-') as d:
 root=Path(d); (root/'React').mkdir(); (root/'UIKit').mkdir()
 (root/'UIKit/UIKit.h').write_text('''#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
@interface UIView : NSObject
@property(nonatomic,strong) UIView *superview;
@property(nonatomic,copy) NSString *nativeID;
@end
@interface UITextView : UIView
@property BOOL editable;
@property(nonatomic,strong) id markedTextRange;
@property BOOL contextMenuHidden;
@property NSInteger originalPasteCount;
- (void)paste:(id)sender;
- (BOOL)canPerformAction:(SEL)action withSender:(id)sender;
@end
@interface RCTUITextView : UITextView @end
@interface UIImage : NSObject
@property CGSize size;
@property CGFloat scale;
@property(nonatomic,strong) NSData *data;
@property(nonatomic,strong) NSArray<UIImage *> *images;
- (void)drawInRect:(CGRect)rect;
@end
typedef NS_ENUM(NSInteger, UIGraphicsImageRendererFormatRange) { UIGraphicsImageRendererFormatRangeStandard=1 };
@interface UIGraphicsImageRendererFormat : NSObject
@property CGFloat scale;
@property BOOL opaque;
@property UIGraphicsImageRendererFormatRange preferredRange;
+ (instancetype)defaultFormat;
@end
@interface UIGraphicsImageRendererContext : NSObject @end
@interface UIGraphicsImageRenderer : NSObject
@property CGSize size;
@property(nonatomic,strong) UIGraphicsImageRendererFormat *format;
- (instancetype)initWithSize:(CGSize)size format:(UIGraphicsImageRendererFormat *)format;
- (UIImage *)imageWithActions:(void (^)(UIGraphicsImageRendererContext *context))actions;
@end
NSData *UIImagePNGRepresentation(UIImage *image);
@interface UIPasteboard : NSObject
@property BOOL hasImages;
@property(nonatomic,strong) NSData *data;
@property(nonatomic,strong) UIImage *image;
@property(nonatomic,strong) NSString *dataType;
@property(nonatomic,readonly) NSArray *pasteboardTypes;
+ (instancetype)generalPasteboard;
- (NSData *)dataForPasteboardType:(NSString *)type;
@end
''')
 (root/'React/UIView+React.h').write_text('#import <UIKit/UIKit.h>\n')
 (root/'React/RCTEventEmitter.h').write_text('''#import <Foundation/Foundation.h>
typedef void (^RCTPromiseResolveBlock)(id);
typedef void (^RCTPromiseRejectBlock)(NSString *, NSString *, NSError *);
#define RCT_REMAP_METHOD(name, ...) - (void)__VA_ARGS__
#define RCT_EXPORT_METHOD(...) - (void)__VA_ARGS__
#define RCT_EXPORT_MODULE(...)
@interface RCTEventEmitter : NSObject
- (void)sendEventWithName:(NSString *)name body:(id)body;
@end
''')
 source='''#import <UIKit/UIKit.h>
#import <React/RCTEventEmitter.h>
#import <objc/runtime.h>
#import <ImageIO/ImageIO.h>
static NSMutableArray *events;
static NSURL *testDirectory;
@implementation UIView @end
@implementation UITextView
- (void)paste:(id)sender { self.originalPasteCount++; }
- (BOOL)canPerformAction:(SEL)action withSender:(id)sender { return NO; }
@end
@implementation RCTUITextView @end
static CGSize lastEncodedSize;
static CGSize lastDrawSize;
static NSUInteger fallbackEncodeCount;
static NSData *syntheticImage(CGSize size, NSString *type) {
 CGColorSpaceRef color=CGColorSpaceCreateDeviceRGB();
 CGContextRef context=CGBitmapContextCreate(NULL,size.width,size.height,8,(NSUInteger)size.width*4,color,kCGImageAlphaPremultipliedLast);
 CGContextSetRGBFillColor(context,0.5,0.2,0.1,0.5);CGContextFillRect(context,CGRectMake(0,0,size.width,size.height));
 CGImageRef image=CGBitmapContextCreateImage(context);CGContextRelease(context);CGColorSpaceRelease(color);
 NSMutableData *data=[NSMutableData new];
 CGImageDestinationRef destination=CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data,(__bridge CFStringRef)type,1,NULL);
 CGImageDestinationAddImage(destination,image,NULL);CGImageDestinationFinalize(destination);CFRelease(destination);CGImageRelease(image);return data;
}
@implementation UIImage
- (void)drawInRect:(CGRect)rect { lastDrawSize=rect.size; }
@end
@implementation UIGraphicsImageRendererFormat
+ (instancetype)defaultFormat { return [self new]; }
@end
@implementation UIGraphicsImageRendererContext @end
@implementation UIGraphicsImageRenderer
- (instancetype)initWithSize:(CGSize)size format:(UIGraphicsImageRendererFormat *)format { if((self=[super init])) { self.size=size;self.format=format; }return self; }
- (UIImage *)imageWithActions:(void (^)(UIGraphicsImageRendererContext *))actions {
 if(self.format.scale!=1 || self.format.opaque || self.format.preferredRange!=UIGraphicsImageRendererFormatRangeStandard)exit(1);
 actions([UIGraphicsImageRendererContext new]);
 UIImage *image=[UIImage new]; image.size=self.size;image.scale=1;image.data=syntheticImage(self.size,@"public.png");return image;
}
@end
NSData *UIImagePNGRepresentation(UIImage *image) { fallbackEncodeCount++;lastEncodedSize=image.size; return image.data; }
@implementation UIPasteboard
+ (instancetype)generalPasteboard { static UIPasteboard *p; if(!p)p=[UIPasteboard new]; return p; }
- (NSArray *)pasteboardTypes { return @[self.dataType ?: @"public.png"]; }
- (NSData *)dataForPasteboardType:(NSString *)type { return [self.pasteboardTypes containsObject:type] ? self.data : nil; }
@end
@implementation RCTEventEmitter
- (void)sendEventWithName:(NSString *)name body:(id)body { [events addObject:body]; }
@end
@interface TestFileManager : NSFileManager @end
@implementation TestFileManager
- (NSArray<NSURL *> *)URLsForDirectory:(NSSearchPathDirectory)directory inDomains:(NSSearchPathDomainMask)domain { return @[testDirectory]; }
@end
static TestFileManager *testFiles;
static NSFileManager *testDefault(id cls, SEL selector) { return testFiles; }
'''
 source+='#import "'+str(repo/'expo/modules/bitty-runner-tls/ios/BittyComposerPaste.m')+'"\n'
 source+='''
static void check(BOOL condition, NSString *label) { if(!condition){ NSLog(@"FAIL: %@",label); exit(1); } NSLog(@"PASS: %@",label); }
static void pump(void) { NSDate *until=[NSDate dateWithTimeIntervalSinceNow:0.01]; [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:until]; }
static void awaitEvents(NSUInteger count) { NSDate *end=[NSDate dateWithTimeIntervalSinceNow:10]; while(events.count<count && [end timeIntervalSinceNow]>0) pump(); check(events.count>=count,@"native worker settles"); }
int main(void) { @autoreleasepool {
 events=[NSMutableArray new];
 testDirectory=[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString]];
 testFiles=[TestFileManager new];
 [testFiles createDirectoryAtURL:testDirectory withIntermediateDirectories:YES attributes:nil error:nil];
 method_setImplementation(class_getClassMethod(NSFileManager.class,@selector(defaultManager)),(IMP)testDefault);
 NSData *png=[[NSData alloc]initWithBase64EncodedString:@"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aboAAAAASUVORK5CYII=" options:0];
 UIPasteboard *board=UIPasteboard.generalPasteboard; board.data=png; board.hasImages=YES;
 RCTUITextView *view=[RCTUITextView new]; view.editable=YES; view.nativeID=@"bitty-composer-image-paste:test";
 BittyComposerPaste *emitter=[BittyComposerPaste new];
 [view paste:nil]; check(view.originalPasteCount==1,@"unobserved native paste preserves original implementation");
 [emitter startObserving];
 view.nativeID=@"another-input"; [view paste:nil]; check(view.originalPasteCount==2,@"unrelated input preserves original paste");
 view.nativeID=@"bitty-composer-image-paste:test"; board.hasImages=NO; [view paste:nil]; check(view.originalPasteCount==3,@"text paste preserves original implementation");
 board.hasImages=YES; view.markedTextRange=[NSObject new]; [view paste:nil]; check(view.originalPasteCount==4,@"IME composition preserves original implementation"); view.markedTextRange=nil;
 view.editable=NO; [view paste:nil]; check(view.originalPasteCount==5,@"read-only input preserves original implementation"); view.editable=YES;
 check([view canPerformAction:@selector(paste:) withSender:nil],@"image paste action is available only to opted-in editor");
 view.contextMenuHidden=YES; check(![view canPerformAction:@selector(paste:) withSender:nil],@"hidden context menu restriction is preserved"); view.contextMenuHidden=NO;
 [view paste:nil]; awaitEvents(1); NSDictionary *event=events.lastObject;
 check(!event[@"error"] && [event[@"width"] integerValue]==1,@"actual ImageIO metadata validates pasted PNG");
 NSData *stored=[NSData dataWithContentsOfURL:[NSURL URLWithString:event[@"uri"]]];
 check([stored isEqual:png],@"native atomic staging preserves original PNG bytes");
 NSString *json=[[NSString alloc]initWithData:[NSJSONSerialization dataWithJSONObject:event options:0 error:nil] encoding:NSUTF8StringEncoding];
 check(![json containsString:@"base64"] && ![json containsString:@"iVBOR"],@"native event contains file reference and metadata only");
 check(view.originalPasteCount==5,@"image capture does not insert text or invoke native paste twice");
 [emitter stopObserving]; [view paste:nil]; check(view.originalPasteCount==6,@"stopping observation restores ordinary paste behavior");
 [emitter startObserving]; [events removeAllObjects];
 [view paste:nil]; [view paste:nil]; [view paste:nil];
 check(emitter.activePasteCount==2,@"native work admits at most two concurrent image pastes");
 check(events.count==1 && events[0][@"error"],@"a saturated paste queue returns an explicit error");
 awaitEvents(3);
 for (NSDictionary *staged in events) if (staged[@"uri"]) [emitter releaseStagedImage:staged[@"uri"]];
 [emitter releaseStagedImage:event[@"uri"]];
 NSDate *releaseDeadline=[NSDate dateWithTimeIntervalSinceNow:2];
 while(emitter.stagedImages.count && [releaseDeadline timeIntervalSinceNow]>0) pump();
 check(emitter.stagedImages.count==0,@"JS acknowledgement removes only native staging files");
 [events removeAllObjects]; board.data=[@"broken image" dataUsingEncoding:NSUTF8StringEncoding];
 [view paste:nil]; awaitEvents(1);
 check([events[0][@"error"] containsString:@"画像形式"] && ![events[0][@"error"] containsString:@"25MB"] && !events[0][@"uri"],@"invalid clipboard bytes report format failure rather than a size violation");
 [events removeAllObjects]; board.data=[NSMutableData dataWithLength:257*1024*1024];
 [view paste:nil]; awaitEvents(1);
 check([events[0][@"error"] containsString:@"257.0MB"] && !events[0][@"uri"],@"source byte safety bound reports measured size before ImageIO decoding");
 [events removeAllObjects]; board.data=[NSData data];
 UIImage *fallback=[UIImage new]; fallback.size=CGSizeMake(8000,6000); fallback.scale=1; fallback.data=png; board.image=fallback;
 [view paste:nil]; awaitEvents(1);event=events[0];
 check(!event[@"error"] && [event[@"width"] integerValue]==4096 && [event[@"height"] integerValue]==3072 && fallbackEncodeCount==1 && lastEncodedSize.width==4096 && lastEncodedSize.height==3072 && lastDrawSize.width==4096,@"empty encoded representation falls back to bounded drawing before any PNG encoding");
 [emitter releaseStagedImage:event[@"uri"]];pump();
 [events removeAllObjects];fallback.size=CGSizeMake(9000,8000);board.data=nil;
 [view paste:nil];awaitEvents(1);
 check([events[0][@"error"] containsString:@"6400万画素"] && fallbackEncodeCount==1,@"unsafe UIImage fallback pixel count is rejected before rendering or encoding");
 [events removeAllObjects]; fallback.size=CGSizeMake(32769,1);
 [view paste:nil]; awaitEvents(1);
 check([events[0][@"error"] containsString:@"32769×1"] && fallbackEncodeCount==1,@"fallback source dimension safety guard is applied before encoding");
 [events removeAllObjects];board.dataType=@"public.jpeg";
 board.data=syntheticImage(CGSizeMake(8000,6000),@"public.jpeg");
 [view paste:nil];awaitEvents(1);event=events[0];
 check(!event[@"error"] && [event[@"width"] integerValue]==4096 && [event[@"height"] integerValue]==3072 && [event[@"mimeType"] isEqual:@"image/jpeg"] && fallbackEncodeCount==1,@"48 MP encoded JPEG is downsampled through ImageIO instead of the UIImage fallback");
 [emitter releaseStagedImage:event[@"uri"]];pump();
 [events removeAllObjects];board.dataType=@"public.tiff";board.data=syntheticImage(CGSizeMake(32,16),@"public.tiff");
 [view paste:nil];awaitEvents(1);event=events[0];
 check(!event[@"error"] && [event[@"width"] integerValue]==32 && [event[@"height"] integerValue]==16 && fallbackEncodeCount==1,@"advertised TIFF representation is normalized before considering an unsafe UIImage fallback");
 [emitter releaseStagedImage:event[@"uri"]];pump();
 board.image=nil;board.data=png;board.dataType=@"public.png";
 NSURL *stageDirectory=[testDirectory URLByAppendingPathComponent:@"chat-media-staging"];
 for (NSUInteger i=0;i<40;i++) {
   NSURL *file=[stageDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
   [png writeToURL:file atomically:YES];
   [testFiles setAttributes:@{NSFileCreationDate:[NSDate dateWithTimeIntervalSinceNow:-120]}
       ofItemAtPath:file.path error:nil];
 }
 NSUInteger full=BittyPruneComposerStaging(stageDirectory);
 NSArray *remaining=[testFiles contentsOfDirectoryAtURL:stageDirectory includingPropertiesForKeys:nil options:0 error:nil];
 check(full==8 && remaining.count>=8 && remaining.count<40,@"restart cleanup examines a bounded batch and retains admission backpressure");
 for (NSUInteger i=0;i<8 && remaining.count;i++) {
   BittyPruneComposerStaging(stageDirectory);
   remaining=[testFiles contentsOfDirectoryAtURL:stageDirectory includingPropertiesForKeys:nil options:0 error:nil];
 }
 check(remaining.count==0,@"repeated bounded cleanup removes abandoned native handoff files");
 NSURL *foreign=[stageDirectory URLByAppendingPathComponent:@"unrelated.txt"];
 [png writeToURL:foreign atomically:YES];
 check(BittyPruneComposerStaging(stageDirectory)==0 && [testFiles fileExistsAtPath:foreign.path],@"cleanup ignores files outside the native staging identity format");
 for (NSUInteger i=0;i<8;i++) [png writeToURL:[stageDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString] atomically:YES];
 check(BittyPruneComposerStaging(stageDirectory)==8,@"fresh handoff files remain protected after restart");
 [testFiles removeItemAtURL:testDirectory error:nil];
 NSLog(@"All native boundary checks passed; UIKit/RN are fixtures, ImageIO/files/production interception are real.");
 } return 0; }
'''
 (root/'harness.m').write_text(source)
 subprocess.run(['xcrun','clang','-fobjc-arc','-fblocks','-Wno-incompatible-pointer-types','-framework','Foundation','-framework','CoreGraphics','-framework','ImageIO','-I',str(root),str(root/'harness.m'),'-o',str(root/'harness')],check=True)
 subprocess.run([str(root/'harness')],check=True)
