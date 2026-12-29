#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#import "BittyRunnerTLS.h"
#import "ENRMImageDownloader.h"
#import "BittyRunnerMediaLoader.h"
#import "BittyRunnerSocket.h"
// Minimal AVFoundation request fixtures drive the production incremental loader
// over actual TLS, including ranges AVAsset's tiny metadata fixture needn't ask for.
@interface TestMediaData : NSObject
@property(nonatomic) long long currentOffset;
@property(nonatomic) long long requestedOffset;
@property(nonatomic) NSInteger requestedLength;
@property(nonatomic) BOOL requestsAllDataToEndOfResource;
@property(nonatomic, strong) NSMutableData *received;
- (void)respondWithData:(NSData *)data;
@end
@implementation TestMediaData
- (void)respondWithData:(NSData *)data { [self.received appendData:data]; self.currentOffset += data.length; }
@end
@interface TestMediaInfo : NSObject
@property(nonatomic, copy) NSString *contentType;
@property(nonatomic) long long contentLength;
@property(nonatomic) BOOL byteRangeAccessSupported;
@end
@implementation TestMediaInfo
@end
@interface TestMediaLoading : NSObject
@property(nonatomic, strong) NSURLRequest *request;
@property(nonatomic, strong) TestMediaData *dataRequest;
@property(nonatomic, strong) TestMediaInfo *contentInformationRequest;
@property(nonatomic) BOOL isCancelled;
@property(nonatomic) BOOL isFinished;
@property(nonatomic, strong) NSError *error;
- (void)finishLoading;
- (void)finishLoadingWithError:(NSError *)error;
@end
@implementation TestMediaLoading
- (void)finishLoading { self.isFinished = YES; }
- (void)finishLoadingWithError:(NSError *)error { self.error = error; self.isFinished = YES; }
@end
static TestMediaLoading *mediaRequest(NSString *origin, NSString *path, NSInteger offset, NSInteger length) {
  TestMediaLoading *loading = [TestMediaLoading new];
  NSURL *url = [[BittyRunnerTLS shared] mediaURL:[NSURL URLWithString:[origin stringByAppendingString:path]] headers:@{}];
  loading.request = [NSURLRequest requestWithURL:url];
  loading.dataRequest = [TestMediaData new];
  loading.dataRequest.requestedOffset = offset;
  loading.dataRequest.requestedLength = length;
  loading.dataRequest.received = [NSMutableData new];
  loading.contentInformationRequest = [TestMediaInfo new];
  return loading;
}
static BOOL waitFor(NSTimeInterval timeout, BOOL (^done)(void)) {
  NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:timeout];
  while (!done() && deadline.timeIntervalSinceNow > 0) [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  return done();
}
static BOOL waitUntil(BOOL (^done)(void)) { return waitFor(6, done); }

@interface ENRMImageDownloader (TestNetwork)
+ (void)setOffline:(BOOL)value;
@end

// Toggle the same connection state used by the production path monitor.
@interface RetryReader : NSObject
@property (nonatomic, strong) NSDictionary *source;
@property (nonatomic) NSUInteger attempt;
@property (nonatomic) BOOL done;
@end
@implementation RetryReader
- (void)resume:(NSNotification *)note {
  [[ENRMImageDownloader shared] downloadSource:self.source cacheKey:@"offline" attempt:self.attempt
      active:^BOOL { return YES; } completion:^(RCTUIImage *image, NSUInteger deferred) {
        if (!deferred) { self.done = YES; return; }
        NSCAssert(deferred == self.attempt + 1, @"Retry budget must survive a connection change");
        self.attempt = deferred;
        [ENRMImageDownloader setOffline:NO];
      }];
  [ENRMImageDownloader setOffline:YES];
}
@end

static RCTUIImage *downloadImage(ENRMImageDownloader *downloader, NSString *origin, NSString *path, BOOL authenticated) {
  __block BOOL done = NO;
  __block RCTUIImage *image;
  NSDictionary *source = @{@"uri":[origin stringByAppendingString:path],
    @"headers":authenticated ? @{@"Authorization":@"Bearer temporary-native-test-only"} : @{}};
  // Different trust scenarios must exercise TLS, not an earlier successful cache entry.
  [downloader downloadSource:source cacheKey:NSUUID.UUID.UUIDString attempt:0 active:^BOOL { return YES; } completion:^(RCTUIImage *value, NSUInteger deferred) {
    image = value;
    done = YES;
  }];
  NSCAssert(waitUntil(^BOOL { return done; }), @"Image request timeout");
  return image;
}

static NSString *storagePath;
static NSData *fixtureAnchor;
static NSInteger fixtureCloudPort, fixtureRedirectPort;
static BOOL cloudUsesDefaultTrust;
static IMP originalChallenge;
static void fixturePublicCA(id self, SEL selector, NSURLAuthenticationChallenge *challenge,
    void (^completion)(NSURLSessionAuthChallengeDisposition, NSURLCredential *)) {
  if ([challenge.protectionSpace.host isEqual:@"localhost"] &&
      (challenge.protectionSpace.port == fixtureCloudPort || challenge.protectionSpace.port == fixtureRedirectPort)) {
    ((void (*)(id, SEL, NSURLAuthenticationChallenge *, void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *)))originalChallenge)
      (self, selector, challenge, ^(NSURLSessionAuthChallengeDisposition disposition, NSURLCredential *credential) {
        cloudUsesDefaultTrust = disposition == NSURLSessionAuthChallengePerformDefaultHandling;
        SecTrustRef trust = challenge.protectionSpace.serverTrust;
        SecCertificateRef anchor = SecCertificateCreateWithData(NULL, (__bridge CFDataRef)fixtureAnchor);
        SecTrustSetAnchorCertificates(trust, (__bridge CFArrayRef)@[(__bridge id)anchor]);
        SecTrustSetAnchorCertificatesOnly(trust, true);
        BOOL accepted = cloudUsesDefaultTrust && SecTrustEvaluateWithError(trust, NULL);
        CFRelease(anchor);
        completion(accepted ? NSURLSessionAuthChallengeUseCredential : NSURLSessionAuthChallengeCancelAuthenticationChallenge,
          accepted ? [NSURLCredential credentialForTrust:trust] : nil);
      });
    return;
  }
  ((void (*)(id, SEL, NSURLAuthenticationChallenge *, void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *)))originalChallenge)
    (self, selector, challenge, completion);
}
static NSURL *testConfigurationFile(id self, SEL selector) { return [NSURL fileURLWithPath:storagePath]; }
static NSError *fetch(NSURL *url, NSInteger *status, BOOL defaultSession) {
  __block BOOL done = NO;
  __block NSError *failure;
  __block NSInteger code = 0;
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
  request.timeoutInterval = 4;
  [request setValue:@"Bearer temporary-native-test-only" forHTTPHeaderField:@"Authorization"];
  [request setValue:@"temporary-test-only" forHTTPHeaderField:@"CF-Access-Client-Secret"];
  NSURLSessionConfiguration *configuration = NSURLSessionConfiguration.ephemeralSessionConfiguration;
  NSMutableArray *protocols = [configuration.protocolClasses mutableCopy];
  [protocols insertObject:NSClassFromString(@"BittyRunnerProtocol") atIndex:0];
  configuration.protocolClasses = protocols;
  NSURLSession *session = defaultSession ? [NSURLSession sessionWithConfiguration:configuration] : [[BittyRunnerTLS shared] sessionWithDelegate:nil queue:nil];
  [[session dataTaskWithRequest:request completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
    failure = error;
    code = [(NSHTTPURLResponse *)response statusCode];
    done = YES;
  }] resume];
  NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:6];
  while (!done && [deadline timeIntervalSinceNow] > 0) [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  [session invalidateAndCancel];
  NSCAssert(done, @"Request timeout");
  *status = code;
  return failure;
}
static void check(BOOL condition, NSString *label) {
  if (!condition) { fprintf(stderr,"FAIL: %s\n",label.UTF8String); exit(1); }
  printf("PASS: %s\n",label.UTF8String);
}
int main(int argc, const char *argv[]) { @autoreleasepool {
  NSString *base = @(argv[1]);
  storagePath = [base stringByAppendingPathComponent:@"native-test-config.json"];
  Method method = class_getClassMethod(BittyRunnerTLS.class, NSSelectorFromString(@"configurationFile"));
  method_setImplementation(method, (IMP)testConfigurationFile);
  NSDictionary *initialPorts = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:
      [base stringByAppendingPathComponent:@"ports.json"]] options:0 error:nil];
  NSString *initialOrigin = [NSString stringWithFormat:@"https://localhost:%@", initialPorts[@"trusted"]];
  check(downloadImage([ENRMImageDownloader new], initialOrigin, @"/image.png", YES) == nil,
      @"Unconfigured native image downloader keeps default OS trust");
  [BittyRunnerTLS install];
  __block NSDictionary *diagnostic;
  id observer = [NSNotificationCenter.defaultCenter addObserverForName:@"BittyRunnerMediaDiagnostic" object:nil queue:nil
    usingBlock:^(NSNotification *note) { diagnostic = note.userInfo; }];
  NSMutableURLRequest *sensitiveRequest = [NSMutableURLRequest requestWithURL:
      [NSURL URLWithString:@"https://sensitive-user:sensitive-password@localhost:9443/tts-media/sensitive-id?token=sensitive-query#sensitive-fragment"]];
  [sensitiveRequest setValue:@"sensitive-access-id" forHTTPHeaderField:@"CF-Access-Client-Id"];
  [sensitiveRequest setValue:@"sensitive-access-secret" forHTTPHeaderField:@"CF-Access-Client-Secret"];
  NSHTTPURLResponse *diagnosticResponse = [[NSHTTPURLResponse alloc] initWithURL:sensitiveRequest.URL statusCode:206 HTTPVersion:@"HTTP/1.1"
      headerFields:@{@"Content-Type":@"audio/mpeg", @"Content-Range":@"bytes 0-1/1024"}];
  NSError *underlying = [NSError errorWithDomain:@"sensitive-domain" code:123 userInfo:@{NSLocalizedDescriptionKey:@"sensitive-description"}];
  NSError *nativeFailure = [NSError errorWithDomain:NSURLErrorDomain code:-1011 userInfo:@{NSUnderlyingErrorKey:underlying,
      NSLocalizedDescriptionKey:@"sensitive-error", NSURLErrorFailingURLErrorKey:sensitiveRequest.URL}];
  [[BittyRunnerTLS shared] logMediaStage:@"diagnostic-test" request:sensitiveRequest response:diagnosticResponse error:nativeFailure];
  NSString *serialized = [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:diagnostic options:0 error:nil] encoding:NSUTF8StringEncoding];
  check(![serialized containsString:@"sensitive-"] && [diagnostic[@"origin"] isEqual:@"https://localhost:9443"] &&
      [diagnostic[@"pathKind"] isEqual:@"tts-media"], @"Media diagnostics omit credentials, opaque paths, queries and error descriptions");
  check([diagnostic[@"status"] integerValue] == 206 && [diagnostic[@"rangeTotal"] integerValue] == 1024 &&
      [diagnostic[@"accessSecretPresent"] boolValue] && [diagnostic[@"errors"] count] == 2 &&
      [diagnostic[@"errors"][1][@"domain"] isEqual:@"other"], @"Media diagnostics preserve safe HTTP, credential-presence and native error-code fields");
  diagnostic = nil;
  [[BittyRunnerTLS shared] logMediaStage:@"player-source" request:[NSURLRequest requestWithURL:[NSURL URLWithString:@"file:///application/ui-sound.caf"]]
      response:nil error:nil];
  check(!diagnostic, @"TTS diagnostics do not record unrelated UI audio or video loads");
  NSError *deep = underlying;
  for (NSInteger depth = 0; depth < 8; depth++) deep = [NSError errorWithDomain:NSURLErrorDomain code:-1 userInfo:@{NSUnderlyingErrorKey:deep}];
  NSHTTPURLResponse *untrustedResponse = [[NSHTTPURLResponse alloc] initWithURL:sensitiveRequest.URL statusCode:403 HTTPVersion:@"HTTP/1.1"
      headerFields:@{@"Content-Type":@"text/sensitive-mime", @"Content-Range":@"sensitive-range"}];
  [[BittyRunnerTLS shared] logMediaStage:@"diagnostic-test" request:sensitiveRequest response:untrustedResponse error:deep];
  check([diagnostic[@"mimeType"] isEqual:@"other"] && !diagnostic[@"rangeStart"] && [diagnostic[@"errors"] count] == 5,
      @"Untrusted MIME and Range text is omitted and native error chains are bounded");

  NSDictionary *ports = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:[base stringByAppendingPathComponent:@"ports.json"]] options:0 error:nil];
  NSString *origin = [NSString stringWithFormat:@"https://localhost:%@",ports[@"trusted"]];
  NSString *badOrigin = [NSString stringWithFormat:@"https://localhost:%@",ports[@"rogue"]];
  NSString *ca = [[NSData dataWithContentsOfFile:[base stringByAppendingPathComponent:@"ca.der"]] base64EncodedStringWithOptions:0];
  NSInteger status;
  check(fetch([NSURL URLWithString:origin], &status, YES) != nil, @"Default HTTPS rejects unregistered private CA");
  NSError *configurationError;
  check([[BittyRunnerTLS shared] configureOrigin:origin certificate:ca error:&configurationError], @"QR CA configuration succeeds in isolated store");
  check(fetch([NSURL URLWithString:origin], &status, NO) == nil && status == 200, @"Shared TLS session authenticates paired HTTPS server");
  ENRMImageDownloader *imageDownloader = [ENRMImageDownloader shared];
  check(downloadImage(imageDownloader, origin, @"/image.png", YES) != nil,
      @"Production Markdown image downloader authenticates paired TLS and decodes image");
  NSDictionary *retrySource = @{@"uri":[origin stringByAppendingString:@"/files/media?retry"],
      @"headers":@{@"Authorization":@"Bearer temporary-native-test-only"}};

  __block int decoded = 0;
  __block int deferredCount = 0;
  for (int i = 0; i < 2; i++) {
    [imageDownloader downloadSource:retrySource cacheKey:@"shared-retry" attempt:0 active:^BOOL { return i == 1; }
        completion:^(RCTUIImage *image, NSUInteger deferred) {
      if (image) decoded++;
    }];
  }
  NSDictionary *detached = @{@"uri":[origin stringByAppendingString:@"/files/media?detached"]};
  [imageDownloader downloadSource:detached cacheKey:@"detached" attempt:0 active:^BOOL { return NO; }
      completion:^(RCTUIImage *image, NSUInteger deferred) { if (!image && deferred) deferredCount++; }];
  check(waitUntil(^BOOL { return decoded == 2 && deferredCount == 1; }),
      @"Retry after 503 requires at least one attached Markdown reader");
  [imageDownloader downloadSource:detached cacheKey:@"detached" attempt:0 active:^BOOL { return YES; }
      completion:^(RCTUIImage *image, NSUInteger deferred) { if (image) decoded++; }];
  check(waitUntil(^BOOL { return decoded == 3; }), @"A new reader can load a deferred image");
  RetryReader *reader = [RetryReader new];
  reader.source = @{@"uri":[origin stringByAppendingString:@"/files/media?offline"]};
  [[NSNotificationCenter defaultCenter] addObserver:reader selector:@selector(resume:) name:ENRMImageNetworkAvailable object:nil];
  [reader resume:nil];
  check(waitFor(20, ^BOOL { return reader.done; }) && reader.attempt == 3,
      @"Repeated network recovery resumes Markdown downloads without resetting the three-retry limit");
  [[NSNotificationCenter defaultCenter] removeObserver:reader];
  [ENRMImageDownloader setOffline:NO];
  check(downloadImage(imageDownloader, origin, @"/public-image.png", NO) != nil,
      @"Production header-free Markdown image session uses paired TLS too");
  check(downloadImage(imageDownloader, origin, @"/files/media?path=sensitive-path&token=sensitive-query", YES) != nil,
      @"Runner image diagnostics receive actual decoded download completion");
  check([diagnostic[@"pathKind"] isEqual:@"runner-image"] && [diagnostic[@"decoded"] boolValue] &&
      [diagnostic[@"status"] integerValue] == 200 && [diagnostic[@"authorizationPresent"] boolValue],
      @"Image diagnostics preserve decode result and authentication presence");
  NSString *imageDiagnostic = [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:diagnostic options:0 error:nil]
      encoding:NSUTF8StringEncoding];
  check(![imageDiagnostic containsString:@"sensitive-"] && ![imageDiagnostic containsString:@"temporary-native-test-only"],
      @"Image diagnostics omit source paths, query values and credentials");
  check(downloadImage(imageDownloader, origin, @"/files/media?forbidden", YES) == nil &&
      [diagnostic[@"status"] integerValue] == 403 && ![diagnostic[@"decoded"] boolValue],
      @"Image diagnostics distinguish HTTP rejection from successful decode");
  check(downloadImage(imageDownloader, origin, @"/files/media?invalid", YES) == nil &&
      [diagnostic[@"status"] integerValue] == 200 && ![diagnostic[@"decoded"] boolValue],
      @"Image diagnostics identify a successful HTTP response with invalid image data");
  check(downloadImage(imageDownloader, origin, @"/files/media?redirect", YES) == nil &&
      [diagnostic[@"status"] integerValue] == 302 && ![diagnostic[@"decoded"] boolValue],
      @"Image diagnostics report redirects without forwarding credentials");
  NSURLSession *authenticatedImageSession = [imageDownloader valueForKey:@"authenticatedSession"];
  NSURLSession *defaultImageSession = [imageDownloader valueForKey:@"session"];
  check(!authenticatedImageSession.configuration.URLCache &&
      authenticatedImageSession.configuration.requestCachePolicy == NSURLRequestReloadIgnoringLocalCacheData &&
      authenticatedImageSession.configuration.timeoutIntervalForRequest == 15 &&
      authenticatedImageSession.configuration.timeoutIntervalForResource == 30 &&
      defaultImageSession.configuration.URLCache != nil,
      @"Image TLS integration preserves separate authenticated cache policy and timeouts");
  check(downloadImage(imageDownloader, origin, @"/redirect", YES) == nil,
      @"Production image downloader rejects redirected credentials");
  check(downloadImage(imageDownloader, badOrigin, @"/files/media", YES) == nil &&
      [diagnostic[@"errors"] count] > 0 && ![diagnostic[@"decoded"] boolValue],
      @"Image diagnostics preserve TLS error domain and code without raw descriptions");
  check(downloadImage(imageDownloader, badOrigin, @"/image.png", YES) == nil,
      @"Image paired trust does not cover another port");
  check(fetch([NSURL URLWithString:[origin stringByAppendingString:@"/protocol"]], &status, YES) == nil && status == 200, @"Explicit configuration protocol class covers URLSession");
  check(![[BittyRunnerTLS shared] handlesURL:[NSURL URLWithString:badOrigin]], @"Paired trust is restricted to its exact port");
  check(fetch([NSURL URLWithString:[origin stringByAppendingString:@"/redirect"]], &status, NO) == nil && status == 302, @"Redirect is not followed to another server");
  check([[BittyRunnerTLS shared] configureOrigin:badOrigin certificate:ca error:&configurationError], @"Pair test rogue endpoint with expected CA");
  check(downloadImage(imageDownloader, badOrigin, @"/image.png", YES) == nil,
      @"Production image downloader rejects unpaired CA certificate");
  check(fetch([NSURL URLWithString:badOrigin], &status, NO) != nil, @"Wrong CA server certificate is rejected");
  NSString *wrongName = [NSString stringWithFormat:@"https://127.0.0.1:%@",ports[@"trusted"]];
  check([[BittyRunnerTLS shared] configureOrigin:wrongName certificate:ca error:&configurationError], @"Set mismatched hostname test endpoint");
  check(downloadImage(imageDownloader, wrongName, @"/image.png", YES) == nil,
      @"Production image downloader rejects mismatched hostname");
  check(fetch([NSURL URLWithString:wrongName], &status, NO) != nil, @"Wrong hostname is rejected even with paired CA");
  NSString *expiredOrigin = [NSString stringWithFormat:@"https://localhost:%@", ports[@"expired"]];
  check([[BittyRunnerTLS shared] configureOrigin:expiredOrigin certificate:ca error:&configurationError], @"Set expired leaf test endpoint");
  check(downloadImage(imageDownloader, expiredOrigin, @"/image.png", YES) == nil,
      @"Production image downloader rejects expired server certificate");
  check(fetch([NSURL URLWithString:expiredOrigin], &status, NO) != nil, @"Expired server leaf is rejected");
  check(![[BittyRunnerTLS shared] configureOrigin:@"http://localhost:8788" certificate:ca error:&configurationError], @"Plain HTTP cannot become a paired TLS endpoint");
  check([[BittyRunnerTLS shared] configureOrigin:@"" certificate:@"" error:&configurationError], @"Clear pairing succeeds");
  check(fetch([NSURL URLWithString:origin], &status, YES) != nil, @"Default OS trust remains unchanged after clearing pairing");
  check(downloadImage(imageDownloader, origin, @"/image.png", YES) == nil,
      @"Existing image sessions return to default OS trust after clearing pairing");
  check([[BittyRunnerTLS shared] configureOrigin:origin certificate:ca error:&configurationError], @"Restore media test pairing");
  __block BOOL opened = NO, textReceived = NO, binaryReceived = NO, largeReceived = NO, closed = NO;
  BittyRunnerSocket *socket = [BittyRunnerSocket new];
  __weak BittyRunnerSocket *weakSocket = socket;
  socket.emit = ^(NSDictionary *event) {
    BittyRunnerSocket *socket = weakSocket;
    NSString *type = event[@"type"];
    if ([type isEqual:@"open"]) {
      opened = YES;
      [socket.task sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithString:@"test echo"] completionHandler:^(NSError *error) {}];
    } else if ([type isEqual:@"message"]) {
      if ([event[@"binary"] boolValue]) {
        binaryReceived = [event[@"data"] isEqual:@"AAECAw=="];
        [socket.task cancelWithCloseCode:NSURLSessionWebSocketCloseCodeNormalClosure reason:nil];
        [socket finishCode:1000 reason:@"test complete" error:NO];
      } else {
        if ([event[@"data"] length] > 1024 * 1024) { largeReceived = YES; return; }
        textReceived = [event[@"data"] isEqual:@"test echo"];
        [socket.task sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithData:[[NSData alloc] initWithBase64EncodedString:@"AAECAw==" options:0]] completionHandler:^(NSError *error) {}];
      }
    } else if ([type isEqual:@"close"]) closed = YES;
  };
  NSMutableURLRequest *websocketRequest = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:
      [[origin stringByReplacingOccurrencesOfString:@"https:" withString:@"wss:"] stringByAppendingString:@"/runner-ws"]]];
  [websocketRequest setValue:@"Bearer temporary-native-test-only" forHTTPHeaderField:@"Authorization"];
  socket.session = [[BittyRunnerTLS shared] sessionWithDelegate:socket queue:NSOperationQueue.mainQueue];
  socket.task = [socket.session webSocketTaskWithRequest:websocketRequest];
  [socket.task resume];
  NSDate *socketDeadline = [NSDate dateWithTimeIntervalSinceNow:8];
  while (!closed && socketDeadline.timeIntervalSinceNow > 0) [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  check(opened && textReceived, @"Production WebSocket receives text through paired TLS");
  check(binaryReceived, @"Production WebSocket receives binary frames through paired TLS");
  check(largeReceived, @"Production WebSocket preserves envelopes larger than one MiB");
  check(closed && socket.terminal, @"Production WebSocket cancellation closes its session");
  socket.emit = nil;
  NSURL *media = [[BittyRunnerTLS shared] mediaURL:[NSURL URLWithString:[origin stringByAppendingString:@"/test.mp4"]] headers:@{}];
  AVURLAsset *asset = [AVURLAsset URLAssetWithURL:media options:nil];
  [BittyRunnerMediaLoader attachToAsset:asset headers:@{@"Authorization":@"Bearer temporary-native-test-only",@"CF-Access-Client-Secret":@"temporary-test-only"}];
  __block BOOL mediaDone = NO;
  [asset loadValuesAsynchronouslyForKeys:@[@"playable",@"duration"] completionHandler:^{ mediaDone = YES; }];
  NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:8];
  while (!mediaDone && deadline.timeIntervalSinceNow > 0) [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  NSError *mediaError;
  AVKeyValueStatus mediaStatus = [asset statusOfValueForKey:@"playable" error:&mediaError];
  if (mediaError) fprintf(stderr, "Media error %ld\n", (long)mediaError.code);
  check(mediaDone && mediaStatus == AVKeyValueStatusLoaded && asset.playable, @"Production media loader loads playable MP4 with private CA");
  check(fabs(CMTimeGetSeconds(asset.duration) - 2.0) < 0.01, @"Production media loader reports correct duration");
  [asset cancelLoading];
  BittyRunnerMediaLoader *loader = objc_getAssociatedObject(asset, @selector(attachToAsset:headers:));
  NSOperationQueue *loaderQueue = [loader valueForKey:@"queue"];
  TestMediaLoading *first = mediaRequest(origin, @"/test.mp4", 100, 48);
  TestMediaLoading *second = mediaRequest(origin, @"/test.mp4", 400, 72);
  [loaderQueue addOperationWithBlock:^{
    [loader resourceLoader:asset.resourceLoader shouldWaitForLoadingOfRequestedResource:(id)first];
    [loader resourceLoader:asset.resourceLoader shouldWaitForLoadingOfRequestedResource:(id)second];
  }];
  check(waitUntil(^BOOL{ return first.isFinished && second.isFinished; }) && !first.error && !second.error,
        @"Concurrent nonzero-offset media ranges complete");
  NSData *fixture = [NSData dataWithContentsOfFile:[base stringByAppendingPathComponent:@"test.mp4"]];
  check([first.dataRequest.received isEqual:[fixture subdataWithRange:NSMakeRange(100,48)]] &&
        [second.dataRequest.received isEqual:[fixture subdataWithRange:NSMakeRange(400,72)]],
        @"Range seek data matches the exact requested bytes");
  TestMediaLoading *malformed = mediaRequest(origin, @"/malformed.mp4", 300, 48);
  [loaderQueue addOperationWithBlock:^{
    [loader resourceLoader:asset.resourceLoader shouldWaitForLoadingOfRequestedResource:(id)malformed];
  }];
  check(waitUntil(^BOOL{ return malformed.isFinished; }) && malformed.error.code == NSURLErrorBadServerResponse &&
        malformed.dataRequest.received.length == 0, @"Incorrect server Content-Range is rejected before media delivery");
  TestMediaLoading *slow = mediaRequest(origin, @"/slow.mp4", 0, 200000);
  [loaderQueue addOperationWithBlock:^{
    [loader resourceLoader:asset.resourceLoader shouldWaitForLoadingOfRequestedResource:(id)slow];
  }];
  check(waitUntil(^BOOL{ return slow.dataRequest.received.length > 0; }), @"Media delivers incremental bytes before transfer completion");
  slow.isCancelled = YES;
  [loaderQueue addOperationWithBlock:^{
    [loader resourceLoader:asset.resourceLoader didCancelLoadingRequest:(id)slow];
  }];
  check(waitUntil(^BOOL{ return [(NSDictionary *)[loader valueForKey:@"requests"] count] == 0; }) && !slow.isFinished,
        @"Active media cancellation removes and cancels its network request");
  NSString *cloudOrigin = [NSString stringWithFormat:@"https://localhost:%@", ports[@"cloud"]];
  NSDictionary *cloudHeaders = @{@"cf-access-client-id":@"test-cloud-id", @"CF-Access-Client-Secret":@"test-cloud-secret"};
  NSURL *cloudURL = [NSURL URLWithString:[cloudOrigin stringByAppendingString:@"/cloud.mp4"]];
  check([[[BittyRunnerTLS shared] mediaURL:cloudURL headers:@{}] isEqual:cloudURL], @"Uncredentialed nonpaired media keeps the native AV path");
  check(![[BittyRunnerTLS shared] handlesURL:cloudURL], @"Authenticated Cloudflare media does not gain paired CA trust");
  check(fetch(cloudURL, &status, NO) != nil, @"Unpaired private CA remains rejected by normal OS trust");
  fixtureAnchor = [NSData dataWithContentsOfFile:[base stringByAppendingPathComponent:@"ca.der"]];
  fixtureCloudPort = [ports[@"cloud"] integerValue];
  fixtureRedirectPort = [ports[@"redirected"] integerValue];
  Method trustMethod = class_getInstanceMethod(BittyRunnerTLS.class, @selector(handleChallenge:completion:));
  originalChallenge = method_setImplementation(trustMethod, (IMP)fixturePublicCA);
  AVURLAsset *cloudAsset = [AVURLAsset URLAssetWithURL:[[BittyRunnerTLS shared] mediaURL:cloudURL headers:cloudHeaders] options:nil];
  [BittyRunnerMediaLoader attachToAsset:cloudAsset headers:cloudHeaders];
  __block BOOL cloudDone = NO;
  [cloudAsset loadValuesAsynchronouslyForKeys:@[@"playable"] completionHandler:^{ cloudDone = YES; }];
  check(waitUntil(^BOOL{ return cloudDone; }) && cloudAsset.playable && cloudUsesDefaultTrust,
        @"Authenticated media loads through source-scoped transport (test-only CA fixture)");
  BittyRunnerMediaLoader *cloudLoader = objc_getAssociatedObject(cloudAsset, @selector(attachToAsset:headers:));
  NSOperationQueue *cloudQueue = [cloudLoader valueForKey:@"queue"];
  TestMediaLoading *redirected = mediaRequest(origin, @"/cloud-redirect.mp4", 0, 2);
  redirected.request = [NSURLRequest requestWithURL:[[BittyRunnerTLS shared] mediaURL:
      [NSURL URLWithString:[cloudOrigin stringByAppendingString:@"/cloud-redirect.mp4"]] headers:cloudHeaders]];
  [cloudQueue addOperationWithBlock:^{
    [cloudLoader resourceLoader:cloudAsset.resourceLoader shouldWaitForLoadingOfRequestedResource:(id)redirected];
  }];
  check(waitUntil(^BOOL{ return redirected.isFinished; }) && redirected.error && redirected.dataRequest.received.length == 0,
        @"Credentialled media rejects a cross-origin redirect before delivery");
  TestMediaLoading *changedOrigin = mediaRequest(origin, @"/cloud.mp4", 0, 2);
  NSURLComponents *changedURL = [NSURLComponents componentsWithURL:cloudAsset.URL resolvingAgainstBaseURL:NO];
  changedURL.port = @(fixtureRedirectPort);
  changedOrigin.request = [NSURLRequest requestWithURL:changedURL.URL];
  [cloudQueue addOperationWithBlock:^{
    [cloudLoader resourceLoader:cloudAsset.resourceLoader shouldWaitForLoadingOfRequestedResource:(id)changedOrigin];
  }];
  check(waitUntil(^BOOL{ return changedOrigin.isFinished; }) && changedOrigin.error && changedOrigin.dataRequest.received.length == 0,
        @"Credentialled asset refuses a requested resource at a different source port");
  TestMediaLoading *missingAuth = mediaRequest(origin, @"/cloud.mp4", 0, 2);
  missingAuth.request = [NSURLRequest requestWithURL:[[BittyRunnerTLS shared] mediaURL:cloudURL headers:cloudHeaders]];
  AVURLAsset *unauthAsset = [AVURLAsset URLAssetWithURL:missingAuth.request.URL options:nil];
  [BittyRunnerMediaLoader attachToAsset:unauthAsset headers:@{}];
  BittyRunnerMediaLoader *unauthLoader = objc_getAssociatedObject(unauthAsset, @selector(attachToAsset:headers:));
  [[unauthLoader valueForKey:@"queue"] addOperationWithBlock:^{
    [unauthLoader resourceLoader:unauthAsset.resourceLoader shouldWaitForLoadingOfRequestedResource:(id)missingAuth];
  }];
  check(waitUntil(^BOOL{ return missingAuth.isFinished; }) && missingAuth.error,
        @"Missing media credentials fail the dummy Access gate");
  [cloudAsset cancelLoading];
  method_setImplementation(trustMethod, originalChallenge);
  printf("ALL NATIVE HTTP, WEBSOCKET AND MEDIA TESTS PASSED\n");
}}
