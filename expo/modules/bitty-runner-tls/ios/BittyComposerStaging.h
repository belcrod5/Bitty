#import <Foundation/Foundation.h>

// Only transient clipboard handoff files live here. Managed draft originals
// have a separate directory and are never considered by this cleanup.
static inline NSUInteger BittyPruneComposerStaging(NSURL *directory) {
  NSDirectoryEnumerator<NSURL *> *files = [NSFileManager.defaultManager enumeratorAtURL:directory
      includingPropertiesForKeys:@[NSURLCreationDateKey, NSURLIsRegularFileKey]
      options:NSDirectoryEnumerationSkipsSubdirectoryDescendants errorHandler:nil];
  NSUInteger retained = 0;
  for (NSUInteger examined = 0; examined < 32; examined++) {
    NSURL *file = files.nextObject;
    if (!file) return retained;
    if (![[NSUUID alloc] initWithUUIDString:file.lastPathComponent]) continue;
    NSDictionary *properties = [file resourceValuesForKeys:@[NSURLCreationDateKey, NSURLIsRegularFileKey] error:nil];
    NSDate *created = properties[NSURLCreationDateKey];
    if ([properties[NSURLIsRegularFileKey] boolValue] && created && -created.timeIntervalSinceNow > 60) {
      if ([NSFileManager.defaultManager removeItemAtURL:file error:nil]) continue;
    }
    if (++retained >= 8) return retained;
  }
  // The bounded scan has not proved that room remains. Another attempt can
  // advance by deleting the next old batch rather than scanning everything.
  return 8;
}
