#pragma once

#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <math.h>

// These are source-ingress guards, not upload limits or a process RSS limit.
// ImageIO downsamples before the upload's 25 MiB / 40 MP validation.
static const NSUInteger BittyComposerMaxSourceBytes = 256 * 1024 * 1024;
static const NSUInteger BittyComposerImageEdge = 4096;

static NSString *BittyComposerSourceDimensionsError(double width, double height) {
  if (!isfinite(width) || !isfinite(height) || width <= 0 || height <= 0) {
    return @"画像形式を読み込めませんでした。PNG・JPEG画像をお試しください。";
  }
  if (width > 32768 || height > 32768 || width * height > 64000000) {
    return [NSString stringWithFormat:@"元画像が大きすぎて縮小できません（現在 %.0f×%.0fpx）。6400万画素・縦横32768px以下の画像をお試しください。", width, height];
  }
  return nil;
}

// The returned data stays native. Both callers emit only the staged file URI
// and final image metadata, never this dictionary's image bytes.
static NSDictionary *BittyNormalizeComposerImage(NSData *data, NSString **error) {
  if (!data.length) {
    *error = @"クリップボードの画像を読み込めませんでした。もう一度コピーしてください。";
    return nil;
  }
  if (data.length > BittyComposerMaxSourceBytes) {
    *error = [NSString stringWithFormat:@"元画像は256MB以下にしてください（現在 %.1fMB）。", data.length / (1024.0 * 1024.0)];
    return nil;
  }
  CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data,
      (__bridge CFDictionaryRef)@{(NSString *)kCGImageSourceShouldCache: @NO});
  @try {
    NSString *type = source ? (__bridge NSString *)CGImageSourceGetType(source) : nil;
    if (![@[@"public.png", @"public.jpeg", @"public.tiff", @"org.webmproject.webp", @"public.heic", @"public.heif"] containsObject:type ?: @""]) {
      *error = @"画像形式を読み込めませんでした。PNG・JPEG画像をお試しください。";
      return nil;
    }
    if (CGImageSourceGetCount(source) != 1) {
      *error = @"複数ページの画像は貼り付けできません。静止画を1枚ずつコピーしてください。";
      return nil;
    }
    NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    double width = [properties[(NSString *)kCGImagePropertyPixelWidth] doubleValue];
    double height = [properties[(NSString *)kCGImagePropertyPixelHeight] doubleValue];
    *error = BittyComposerSourceDimensionsError(width, height);
    if (*error) return nil;
    BOOL jpeg = [type isEqualToString:@"public.jpeg"];
    BOOL png = [type isEqualToString:@"public.png"];
    NSUInteger orientation = [properties[(NSString *)kCGImagePropertyOrientation] unsignedIntegerValue];
    BOOL rotated = orientation >= 5 && orientation <= 8;
    NSDictionary *container = CFBridgingRelease(CGImageSourceCopyProperties(source, NULL));
    NSDictionary *contents = container[(NSString *)kCGImagePropertyFileContentsDictionary];
    BOOL hasAuxiliaryImages = NO;
    for (NSDictionary *imageProperties in contents[(NSString *)kCGImagePropertyImages]) {
      if ([imageProperties[(NSString *)kCGImagePropertyAuxiliaryData] count]) hasAuxiliaryImages = YES;
    }
    // A camera JPEG can contain one primary image plus HDR/depth auxiliary
    // images. Flatten those containers before the server's single-frame check.
    if ((png || jpeg) && !hasAuxiliaryImages && MAX(width, height) <= BittyComposerImageEdge && data.length <= 25 * 1024 * 1024) {
      return @{@"data": data, @"mimeType": jpeg ? @"image/jpeg" : @"image/png",
          @"width": @(rotated ? height : width), @"height": @(rotated ? width : height)};
    }
    // A bounded fit handles noisy/high-bit-depth PNG without switching away
    // from alpha-preserving PNG or encoding an unbounded number of candidates.
    double previousEdge = 0;
    for (NSNumber *edge in @[@(BittyComposerImageEdge), @3072, @2048, @1024]) { @autoreleasepool {
      double targetEdge = MIN(edge.doubleValue, MAX(width, height));
      if (targetEdge == previousEdge) continue;
      previousEdge = targetEdge;
      CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)@{
        (NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
        (NSString *)kCGImageSourceThumbnailMaxPixelSize: @(targetEdge),
      });
      if (!image) break;
      NSMutableData *encoded = [NSMutableData new];
      CGImageDestinationRef destination = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)encoded,
          jpeg ? CFSTR("public.jpeg") : CFSTR("public.png"), 1, NULL);
      if (destination) CGImageDestinationAddImage(destination, image,
          jpeg ? (__bridge CFDictionaryRef)@{(NSString *)kCGImageDestinationLossyCompressionQuality: @0.85} : NULL);
      BOOL written = destination && CGImageDestinationFinalize(destination);
      if (destination) CFRelease(destination);
      NSUInteger outputWidth = CGImageGetWidth(image), outputHeight = CGImageGetHeight(image);
      CGImageRelease(image);
      if (written && encoded.length && encoded.length <= 25 * 1024 * 1024) {
        return @{@"data": encoded, @"mimeType": jpeg ? @"image/jpeg" : @"image/png",
            @"width": @(outputWidth), @"height": @(outputHeight)};
      }
    } }
    *error = @"画像を25MB以下に縮小できませんでした。別の画像をお試しください。";
    return nil;
  } @finally { if (source) CFRelease(source); }
}
