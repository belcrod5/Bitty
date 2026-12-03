#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import "../../../expo/modules/bitty-runner-tls/ios/BittyComposerImage.h"

// Generate camera-like JPEGs through Apple's encoder, including an HDR gain map
// which ImageIO treats as auxiliary data and FFmpeg sees as a second frame.
int main(int argc, char **argv) { @autoreleasepool {
  if (argc != 2) return 1;
  NSString *directory = [NSString stringWithUTF8String:argv[1]];
  CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceDisplayP3);
  CGContextRef context = CGBitmapContextCreate(NULL, 4032, 3024, 8, 0, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
  CGContextSetRGBFillColor(context, .7, .3, .2, 1);
  CGContextFillRect(context, CGRectMake(0, 0, 4032, 3024));
  CGImageRef image = CGBitmapContextCreateImage(context);
  NSMutableDictionary *results = [NSMutableDictionary new];
  for (NSString *name in @[@"plain", @"hdr", @"png"]) {
    BOOL png = [name isEqualToString:@"png"];
    NSMutableData *data = [NSMutableData new];
    CGImageDestinationRef destination = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)data,
        png ? CFSTR("public.png") : CFSTR("public.jpeg"), 1, NULL);
    CGImageDestinationAddImage(destination, image, (__bridge CFDictionaryRef)@{(NSString *)kCGImagePropertyOrientation: png ? @1 : @6});
    if ([name isEqualToString:@"hdr"]) {
      CGImageMetadataRef metadata = CGImageMetadataCreateMutable();
      NSDictionary *auxiliary = @{
        (NSString *)kCGImageAuxiliaryDataInfoData: [NSMutableData dataWithLength:100 * 100],
        (NSString *)kCGImageAuxiliaryDataInfoDataDescription: @{
          @"Width": @100, @"Height": @100, @"BytesPerRow": @100, @"PixelFormat": @1278226488,
        },
        (NSString *)kCGImageAuxiliaryDataInfoMetadata: (__bridge id)metadata,
      };
      CGImageDestinationAddAuxiliaryDataInfo(destination, kCGImageAuxiliaryDataTypeHDRGainMap, (__bridge CFDictionaryRef)auxiliary);
      CFRelease(metadata);
    }
    BOOL written = CGImageDestinationFinalize(destination);
    CFRelease(destination);
    if (!written) return 2;
    NSString *failure = nil;
    NSDictionary *normalized = BittyNormalizeComposerImage(data, &failure);
    if (!normalized) { fprintf(stderr, "%s\n", failure.UTF8String); return 3; }
    if (![data writeToFile:[directory stringByAppendingPathComponent:[name stringByAppendingString:@"-source"]] atomically:YES]
        || ![normalized[@"data"] writeToFile:[directory stringByAppendingPathComponent:name] atomically:YES]) return 4;
    results[name] = @{@"mimeType": normalized[@"mimeType"], @"width": normalized[@"width"], @"height": normalized[@"height"]};
  }
  NSData *json = [NSJSONSerialization dataWithJSONObject:results options:0 error:nil];
  fwrite(json.bytes, 1, json.length, stdout);
  CGImageRelease(image); CGContextRelease(context); CGColorSpaceRelease(space);
  return 0;
}}
