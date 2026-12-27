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
static NSData *imageData(NSUInteger width, NSUInteger height, NSString *type, NSUInteger orientation, NSUInteger frames=1, BOOL transparent=NO) { @autoreleasepool {
 NSBitmapImageRep *image=[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:width pixelsHigh:height bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:width*4 bitsPerPixel:32];
 for(NSUInteger y=0;y<height;y++)for(NSUInteger x=0;x<width;x++) {
  unsigned char *pixel=image.bitmapData+(y*width+x)*4;
  pixel[0]=x<width/2?255:0; pixel[1]=x<width/2?0:255; pixel[2]=0; pixel[3]=(transparent && x<width/2)?128:255;
 }
 NSMutableData *data=[NSMutableData new];
 CGImageDestinationRef destination=CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data,(__bridge CFStringRef)type,frames,NULL);
 for(NSUInteger frame=0;frame<frames;frame++)CGImageDestinationAddImage(destination,image.CGImage,(__bridge CFDictionaryRef)@{(NSString *)kCGImagePropertyOrientation:@(orientation)});
 check(CGImageDestinationFinalize(destination),@"synthetic image fixture encodes"); CFRelease(destination); return data;
} }
static NSData *noisy16BitPng(void) { @autoreleasepool {
 NSUInteger side=4096;
 NSBitmapImageRep *image=[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:side pixelsHigh:side bitsPerSample:16 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:side*8 bitsPerPixel:64];
 uint16_t *pixels=(uint16_t *)image.bitmapData; uint32_t state=123456789;
 for(NSUInteger i=0;i<side*side;i++) {
  for(NSUInteger c=0;c<3;c++) { state^=state<<13;state^=state>>17;state^=state<<5;pixels[i*4+c]=(uint16_t)state; }
  pixels[i*4+3]=65535;
 }
 NSMutableData *png=[NSMutableData new];
 CGImageDestinationRef destination=CGImageDestinationCreateWithData((__bridge CFMutableDataRef)png,CFSTR("public.png"),1,NULL);
 CGImageDestinationAddImage(destination,image.CGImage,NULL);
 check(CGImageDestinationFinalize(destination),@"synthetic 16-bit noise fixture encodes");CFRelease(destination);return png;
} }
static NSDictionary *stage(BittyComposerPasteMac *module, NSString *marker) {
 __block NSDictionary *result;
 dispatch_semaphore_t complete=dispatch_semaphore_create(0);
 [module stageImage:marker resolver:^(id value){ result=@{@"value":value}; dispatch_semaphore_signal(complete); }
   rejecter:^(NSString *code,NSString *message,NSError *error){ result=@{@"code":code,@"message":message}; dispatch_semaphore_signal(complete); }];
 check(dispatch_semaphore_wait(complete,dispatch_time(DISPATCH_TIME_NOW,40*NSEC_PER_SEC))==0,@"native staging settles");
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
 NSData *alpha=imageData(32,16,@"public.tiff",1,1,YES);
 result=paste(module,alpha,NSPasteboardTypeTIFF);value=result[@"value"];
 NSData *alphaPixels=pixelsAtURL([NSURL URLWithString:value[@"uri"]]);
 check(((const unsigned char *)alphaPixels.bytes)[3]<200,@"PNG normalization preserves TIFF transparency");
 [module releaseStagedImage:value[@"uri"]];
 NSData *webp=[[NSData alloc] initWithBase64EncodedString:@"UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAgA0JaACdLoB+AADsAD+8Oj3/yC5YXXI1/8gP+QH/ID/+PIAAAA=" options:0];
 NSURL *webpFile=[testDirectory URLByAppendingPathComponent:@"image.webp"];
 [webp writeToURL:webpFile atomically:YES];
 result=stage(module,webpFile.path);value=result[@"value"];
 check([value[@"mimeType"] isEqual:@"image/png"] && [value[@"width"] integerValue]==2,@"existing WebP image file pastes remain supported through ImageIO normalization");
 [module releaseStagedImage:value[@"uri"]];
 clipboard.data=png;clipboard.type=NSPasteboardTypePNG;clipboard.changeCount++;
 result=stage(module,[NSString stringWithFormat:@"bitty-clipboard-image:%ld",(long)clipboard.changeCount-1]);
 check([result[@"code"] isEqual:@"clipboard_changed"] && !result[@"value"],@"stale paste marker never imports a newer clipboard");
 clipboard.changeWhileReading=YES;
 result=stage(module,[NSString stringWithFormat:@"bitty-clipboard-image:%ld",(long)clipboard.changeCount]);
 check([result[@"code"] isEqual:@"clipboard_changed"],@"clipboard change during native snapshot is rejected");
 result=paste(module,[@"broken" dataUsingEncoding:NSUTF8StringEncoding],NSPasteboardTypePNG);
 check([result[@"message"] containsString:@"画像形式"] && ![result[@"message"] containsString:@"25MB"],@"unreadable image is not reported as a size violation");
 result=paste(module,[NSMutableData dataWithLength:257*1024*1024],NSPasteboardTypePNG);
 check([result[@"message"] containsString:@"257.0MB"] && !result[@"value"],@"source byte safety limit is distinct from the final upload limit");
 NSData *wide=imageData(16385,1,@"public.png",1);
 result=paste(module,wide,NSPasteboardTypePNG); value=result[@"value"];
 check([value[@"width"] integerValue]==4096 && [value[@"height"] integerValue]==1,@"thin source dimensions downsample without zero-sized output");
 [module releaseStagedImage:value[@"uri"]];
 NSData *tooWide=imageData(32769,1,@"public.png",1);
 result=paste(module,tooWide,NSPasteboardTypePNG);
 check([result[@"message"] containsString:@"32769×1"] && !result[@"value"],@"source dimension safety guard remains before decoding");
 NSData *photo=imageData(8000,6000,@"public.jpeg",1);
 result=paste(module,photo,NSPasteboardTypePNG); value=result[@"value"];
 check([value[@"mimeType"] isEqual:@"image/jpeg"] && [value[@"width"] integerValue]==4096 && [value[@"height"] integerValue]==3072 && [value[@"size"] integerValue]<=25*1024*1024,@"48 MP JPEG downscales to 4096 preserving aspect ratio before upload");
 [module releaseStagedImage:value[@"uri"]];
 NSURL *original=[testDirectory URLByAppendingPathComponent:@"写真 # 50% image.jpg"];
 [photo writeToURL:original atomically:YES];
 result=stage(module,original.path); value=result[@"value"];
 check(value && [value[@"width"] integerValue]==4096 && [[NSData dataWithContentsOfURL:original] isEqual:photo],@"raw file path containing spaces hash percent and Unicode is resized without replacing original");
 [module releaseStagedImage:value[@"uri"]];
 result=stage(module,original.absoluteString);value=result[@"value"];
 check(value && [value[@"height"] integerValue]==3072,@"properly encoded local file URI follows the same native ingress");
 [module releaseStagedImage:value[@"uri"]];
 NSURL *link=[testDirectory URLByAppendingPathComponent:@"symbolic-link.jpg"];
 [testFiles createSymbolicLinkAtURL:link withDestinationURL:original error:nil];
 result=stage(module,link.path);check(!result[@"value"],@"native file ingress rejects symbolic links");
 result=stage(module,@"file://another-host/image.jpg");check(!result[@"value"],@"native file ingress rejects remote file hosts");
 NSData *smallJpeg=imageData(32,16,@"public.jpeg",6);
 result=paste(module,smallJpeg,NSPasteboardTypePNG);value=result[@"value"];
 check([value[@"width"] integerValue]==16 && [value[@"height"] integerValue]==32 && [[NSData dataWithContentsOfURL:[NSURL URLWithString:value[@"uri"]]] isEqual:smallJpeg],@"small JPEG retains original bytes and reports oriented display dimensions");
 [module releaseStagedImage:value[@"uri"]];
 NSData *tooManyPixels=imageData(8001,8001,@"public.png",1);
 result=paste(module,tooManyPixels,NSPasteboardTypePNG);
 check([result[@"message"] containsString:@"6400万画素"] && !result[@"value"],@"source pixel safety guard allows 48 MP but rejects above 64 MP");
 @autoreleasepool {
   NSData *noise=noisy16BitPng();
   check(noise.length>25*1024*1024,@"noisy 16-bit PNG exceeds final byte limit despite 4096 pixel edge");
   result=paste(module,noise,NSPasteboardTypePNG);value=result[@"value"];
   check(value && [value[@"width"] integerValue]<4096 && [value[@"size"] integerValue]<=25*1024*1024,@"bounded byte-fit downsizing handles high-bit-depth PNG before upload");
   NSLog(@"16-bit noisy PNG %lu bytes -> %@ bytes at %@x%@",(unsigned long)noise.length,value[@"size"],value[@"width"],value[@"height"]);
   [module releaseStagedImage:value[@"uri"]];
 }
 NSData *pages=imageData(8,8,@"public.tiff",1,2);
 result=paste(module,pages,NSPasteboardTypeTIFF);
 check([result[@"message"] containsString:@"複数ページ"] && !result[@"value"],@"multi-page TIFF is rejected instead of silently losing pages");
 result=stage(module,@"data:image/png;base64,AAAA");
 check(!result[@"value"],@"old byte-bearing native contract is not accepted");
 check(module.activeCount==0 && module.stagedImages.count==0,@"all staging outcomes release native admission and acknowledged files");
 [testFiles removeItemAtURL:testDirectory error:nil];
 NSLog(@"All macOS staging checks passed; clipboard is a fixture, ImageIO/files/production module are real.");
 } return 0; }
'''
    (root / "harness.mm").write_text(source)
    subprocess.run(["xcrun", "clang++", "-std=c++20", "-fobjc-arc", "-fblocks", "-Wno-incompatible-pointer-types", "-framework", "AppKit", "-framework", "ImageIO", "-framework", "UniformTypeIdentifiers", "-I", str(root), str(root / "harness.mm"), "-o", str(root / "harness")], check=True)
    subprocess.run([str(root / "harness")], check=True)
