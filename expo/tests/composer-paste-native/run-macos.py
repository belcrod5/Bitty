#!/usr/bin/env python3
"""Exercise production macOS staging with a fixture clipboard and real ImageIO."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[3]
with tempfile.TemporaryDirectory(prefix="bitty-macos-paste-") as temporary:
    root = Path(temporary)
    (root / "React").mkdir()
    (root / "React/RCTBridgeModule.h").write_text(r'''#import <Foundation/Foundation.h>
typedef void (^RCTPromiseResolveBlock)(id);
typedef void (^RCTPromiseRejectBlock)(NSString *, NSString *, NSError *);
@protocol RCTBridgeModule @end
#define RCT_EXPORT_MODULE(...)
#define RCT_EXPORT_METHOD(...) - (void)__VA_ARGS__
#define RCT_REMAP_METHOD(name, ...) - (void)__VA_ARGS__
''')
    source = r'''#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <objc/runtime.h>
@interface FixturePasteboard : NSObject
@property NSInteger changeCount;
@property BOOL changeWhileReading;
@property(nonatomic,strong) NSData *data;
@property(nonatomic,strong) NSString *type;
- (NSString *)availableTypeFromArray:(NSArray *)types;
- (NSData *)dataForType:(NSString *)type;
@end
@implementation FixturePasteboard
- (NSString *)availableTypeFromArray:(NSArray *)types { return [types containsObject:self.type] ? self.type : nil; }
- (NSData *)dataForType:(NSString *)type { if(self.changeWhileReading)self.changeCount++; return self.data; }
@end
static FixturePasteboard *clipboard;
static NSURL *testDirectory;
static id fixtureClipboard(id cls, SEL selector) { return clipboard; }
@interface FixtureFileManager : NSFileManager @end
@implementation FixtureFileManager
- (NSArray<NSURL *> *)URLsForDirectory:(NSSearchPathDirectory)directory inDomains:(NSSearchPathDomainMask)domain { return @[testDirectory]; }
@end
static FixtureFileManager *testFiles;
static id fixtureFiles(id cls, SEL selector) { return testFiles; }
'''
    source += '#import "' + str(repo / 'expo/macos/bitty-macOS/BittyComposerPaste.mm') + '"\n'
    source += r'''
static void check(BOOL condition, NSString *label) { if(!condition) { NSLog(@"FAIL: %@",label); exit(1); } NSLog(@"PASS: %@",label); }
static NSData *imageData(NSUInteger width, NSUInteger height, NSString *type, NSUInteger orientation, NSUInteger frames=1) {
 NSBitmapImageRep *image=[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:width pixelsHigh:height bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:width*4 bitsPerPixel:32];
 for(NSUInteger y=0;y<height;y++)for(NSUInteger x=0;x<width;x++) {
  unsigned char *pixel=image.bitmapData+(y*width+x)*4;
  pixel[0]=x<width/2?255:0; pixel[1]=x<width/2?0:255; pixel[2]=0; pixel[3]=255;
 }
 NSMutableData *data=[NSMutableData new];
 CGImageDestinationRef destination=CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data,(__bridge CFStringRef)type,frames,NULL);
 for(NSUInteger frame=0;frame<frames;frame++)CGImageDestinationAddImage(destination,image.CGImage,(__bridge CFDictionaryRef)@{(NSString *)kCGImagePropertyOrientation:@(orientation)});
 check(CGImageDestinationFinalize(destination),@"synthetic image fixture encodes"); CFRelease(destination); return data;
}
static NSDictionary *stage(BittyComposerPasteMac *module, NSString *marker) {
 __block NSDictionary *result;
 dispatch_semaphore_t complete=dispatch_semaphore_create(0);
 [module stageImage:marker resolver:^(id value){ result=@{@"value":value}; dispatch_semaphore_signal(complete); }
   rejecter:^(NSString *code,NSString *message,NSError *error){ result=@{@"code":code,@"message":message}; dispatch_semaphore_signal(complete); }];
 check(dispatch_semaphore_wait(complete,dispatch_time(DISPATCH_TIME_NOW,10*NSEC_PER_SEC))==0,@"native staging settles");
 return result;
}
static NSDictionary *paste(BittyComposerPasteMac *module, NSData *data, NSString *type) {
 clipboard.changeCount++; clipboard.data=data; clipboard.type=type; clipboard.changeWhileReading=NO;
 return stage(module,[NSString stringWithFormat:@"bitty-clipboard-image:%ld",(long)clipboard.changeCount]);
}
static NSData *pixelsAtURL(NSURL *url) {
 CGImageSourceRef source=CGImageSourceCreateWithURL((__bridge CFURLRef)url,NULL);
 CGImageRef image=CGImageSourceCreateImageAtIndex(source,0,NULL); CFRelease(source);
 NSUInteger width=CGImageGetWidth(image),height=CGImageGetHeight(image);
 NSMutableData *rgba=[NSMutableData dataWithLength:width*height*4];
 CGColorSpaceRef color=CGColorSpaceCreateDeviceRGB();
 CGContextRef context=CGBitmapContextCreate(rgba.mutableBytes,width,height,8,width*4,color,(CGBitmapInfo)kCGImageAlphaPremultipliedLast | (CGBitmapInfo)kCGBitmapByteOrder32Big);
 CGContextDrawImage(context,CGRectMake(0,0,width,height),image);
 CGContextRelease(context);CGColorSpaceRelease(color);CGImageRelease(image);return rgba;
}
int main(void) { @autoreleasepool {
 clipboard=[FixturePasteboard new]; clipboard.changeCount=1;
 method_setImplementation(class_getClassMethod(NSPasteboard.class,@selector(generalPasteboard)),(IMP)fixtureClipboard);
 testDirectory=[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString]];
 testFiles=[FixtureFileManager new]; [testFiles createDirectoryAtURL:testDirectory withIntermediateDirectories:YES attributes:nil error:nil];
 method_setImplementation(class_getClassMethod(NSFileManager.class,@selector(defaultManager)),(IMP)fixtureFiles);
 BittyComposerPasteMac *module=[BittyComposerPasteMac new];
 check([module methodQueue]==dispatch_get_main_queue(),@"native clipboard snapshot uses the main queue");
 NSData *png=imageData(32,16,@"public.png",1);
 NSDictionary *result=paste(module,png,NSPasteboardTypePNG);
 NSDictionary *value=result[@"value"];
 check(value && [value[@"width"] integerValue]==32 && [value[@"height"] integerValue]==16,@"ordinary PNG stages with real pixel dimensions");
 check([[NSData dataWithContentsOfURL:[NSURL URLWithString:value[@"uri"]]] isEqual:png],@"PNG handoff preserves original bytes");
 NSString *json=[[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:value options:0 error:nil] encoding:NSUTF8StringEncoding];
 check(json.length<1024 && ![json containsString:@"base64"],@"native bridge result is a small file descriptor");
 [module releaseStagedImage:value[@"uri"]];
 NSData *tiff=imageData(4000,2250,@"public.tiff",1);
 check(tiff.length>25*1024*1024,@"ordinary 9 MP clipboard TIFF exceeds the upload byte limit before normalization");
 result=paste(module,tiff,NSPasteboardTypeTIFF); value=result[@"value"];
 check(value && [value[@"mimeType"] isEqual:@"image/png"] && [value[@"width"] integerValue]==4000 && [value[@"height"] integerValue]==2250 && [value[@"size"] integerValue]<25*1024*1024,@"9 MP TIFF normalizes to a small PNG without a JS Base64 roundtrip");
 NSLog(@"Synthetic 9 MP TIFF %lu bytes -> PNG %@ bytes",(unsigned long)tiff.length,value[@"size"]);
 [module releaseStagedImage:value[@"uri"]];
 NSData *rotated=imageData(32,16,@"public.tiff",6);
 result=paste(module,rotated,NSPasteboardTypeTIFF); value=result[@"value"];
 check(value && [value[@"width"] integerValue]==16 && [value[@"height"] integerValue]==32,@"TIFF orientation is normalized and returned dimensions describe actual PNG");
 NSData *rgba=pixelsAtURL([NSURL URLWithString:value[@"uri"]]); const unsigned char *p=(const unsigned char *)rgba.bytes;
 NSUInteger bottom=(32*16-1)*4;
 check(p[0]>200 && p[1]<30 && p[bottom]<30 && p[bottom+1]>200,@"TIFF orientation rotates actual red/green source pixels");
 [module releaseStagedImage:value[@"uri"]];
 clipboard.data=png;clipboard.type=NSPasteboardTypePNG;clipboard.changeCount++;
 result=stage(module,[NSString stringWithFormat:@"bitty-clipboard-image:%ld",(long)clipboard.changeCount-1]);
 check([result[@"code"] isEqual:@"clipboard_changed"] && !result[@"value"],@"stale paste marker never imports a newer clipboard");
 clipboard.changeWhileReading=YES;
 result=stage(module,[NSString stringWithFormat:@"bitty-clipboard-image:%ld",(long)clipboard.changeCount]);
 check([result[@"code"] isEqual:@"clipboard_changed"],@"clipboard change during native snapshot is rejected");
 result=paste(module,[@"broken" dataUsingEncoding:NSUTF8StringEncoding],NSPasteboardTypePNG);
 check([result[@"message"] containsString:@"画像形式"] && ![result[@"message"] containsString:@"25MB"],@"unreadable image is not reported as a size violation");
 result=paste(module,[NSMutableData dataWithLength:26*1024*1024],NSPasteboardTypePNG);
 check([result[@"code"] isEqual:@"image_too_large"] && [result[@"message"] containsString:@"26.0MB"],@"actual PNG byte violation reports measured size");
 NSData *wide=imageData(16385,1,@"public.png",1);
 result=paste(module,wide,NSPasteboardTypePNG);
 check([result[@"code"] isEqual:@"image_dimensions_exceeded"] && [result[@"message"] containsString:@"16385×1"],@"dimension violation reports actual dimensions separately from bytes");
 result=paste(module,[NSMutableData dataWithLength:40000000*4+1024*1024+1],NSPasteboardTypeTIFF);
 check([result[@"code"] isEqual:@"image_too_large"] && [result[@"message"] containsString:@"クリップボードの画像データ"],@"native raw TIFF handoff has an independent byte bound before image decoding");
 NSData *pages=imageData(8,8,@"public.tiff",1,2);
 result=paste(module,pages,NSPasteboardTypeTIFF);
 check([result[@"message"] containsString:@"複数ページ"] && !result[@"value"],@"multi-page TIFF is rejected instead of silently losing pages");
 result=stage(module,@"data:image/png;base64,AAAA");
 check([result[@"message"] containsString:@"再ビルド"],@"old byte-bearing native contract requests app update");
 check(module.activeCount==0 && module.stagedImages.count==0,@"all staging outcomes release native admission and acknowledged files");
 [testFiles removeItemAtURL:testDirectory error:nil];
 NSLog(@"All macOS staging checks passed; clipboard is a fixture, ImageIO/files/production module are real.");
 } return 0; }
'''
    (root / "harness.mm").write_text(source)
    subprocess.run(["xcrun", "clang++", "-std=c++20", "-fobjc-arc", "-fblocks", "-Wno-incompatible-pointer-types", "-framework", "AppKit", "-framework", "ImageIO", "-I", str(root), str(root / "harness.mm"), "-o", str(root / "harness")], check=True)
    subprocess.run([str(root / "harness")], check=True)
