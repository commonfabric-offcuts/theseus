// Included by the signed sender and a separate offline test executable.
#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#include <unistd.h>
#include <errno.h>
#include <arpa/inet.h>
#include <sys/stat.h>
#include <limits.h>

static BOOL privateImageDirectory(const char *path) {
    struct stat st;
    return lstat(path, &st) == 0 && S_ISDIR(st.st_mode) &&
        st.st_uid == geteuid() && (st.st_mode & 07777) == 0700;
}

// Independently derive the same private directory as the isolated child.
// The queue, the caller's environment and the pipe cannot choose this root.
static NSString *imageOutbox(void) {
    char path[PATH_MAX], resolved[PATH_MAX];
    size_t n = confstr(_CS_DARWIN_USER_TEMP_DIR, path, sizeof(path));
    if (n < 2 || n > sizeof(path) || path[0] != '/' || !realpath(path, resolved)) return nil;
    if (!privateImageDirectory(resolved)) return nil;
    NSString *root = [NSString stringWithUTF8String:resolved];
    if (![root hasPrefix:@"/private/var/folders/"] ||
        ![root.lastPathComponent isEqualToString:@"T"]) return nil;
    return [root stringByAppendingPathComponent:@"local.theseus.imessage.outbox"];
}

typedef OSStatus (^PermissionQuery)(BOOL prompt);
typedef BOOL (^DispatchPayload)(NSArray<NSString *> *payload);

static OSStatus checkPermission(BOOL requested, PermissionQuery query) {
    OSStatus result = query(NO);
    return (requested && result == errAEEventWouldRequireUserConsent) ? query(YES) : result;
}

// NSAppleScript is used on the main thread only. Arguments never become source.
static NSAppleEventDescriptor *invoke(NSAppleScript *script, NSArray<NSString *> *payload) {
    NSAppleEventDescriptor *values = [NSAppleEventDescriptor listDescriptor];
    for (NSString *value in payload) {
        [values insertDescriptor:[NSAppleEventDescriptor descriptorWithString:value] atIndex:0];
    }
    NSAppleEventDescriptor *args = [NSAppleEventDescriptor listDescriptor];
    [args insertDescriptor:values atIndex:1];
    NSAppleEventDescriptor *event = [NSAppleEventDescriptor
        appleEventWithEventClass:kASAppleScriptSuite eventID:kASSubroutineEvent
        targetDescriptor:[NSAppleEventDescriptor nullDescriptor]
        returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
    [event setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:@"deliverpayload"]
                 forKeyword:keyASSubroutineName];
    [event setParamDescriptor:args forKeyword:keyDirectObject];
    NSDictionary *error = nil;
    NSAppleEventDescriptor *result = [script executeAppleEvent:event error:&error];
    return error ? nil : result;
}

static BOOL readExactly(int fd, void *bytes, size_t size) {
    uint8_t *p = bytes;
    while (size) {
        ssize_t n = read(fd, p, size);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return NO;
        p += n;
        size -= n;
    }
    return YES;
}

static BOOL validPayload(id value, NSString *outbox) {
    if (![value isKindOfClass:NSArray.class]) return NO;
    NSArray<NSString *> *payload = value;
    if (payload.count < 2 || payload.count > 7) return NO;
    for (id part in payload) {
        if (![part isKindOfClass:NSString.class] || ![part length] ||
            [part rangeOfString:@"\0"].location != NSNotFound) return NO;
    }
    BOOL group = [payload[0] isEqualToString:@"#group-v1"];
    NSUInteger firstImage = group ? 4 : 2;
    if (payload.count < firstImage || payload.count > firstImage + 3) return NO;
    if (group && (payload[1].length > 254 || payload[2].length > 254 ||
                  [payload[1] caseInsensitiveCompare:payload[2]] == NSOrderedSame)) return NO;
    if (payload[0].length > 254 || [payload[firstImage-1] lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 65536)
        return NO;
    // The authoritative recipient, bytes and ledger checks are in the helper.
    // Accept only its generated private paths, in order and in one request.
    for (NSUInteger i = firstImage; i < payload.count; ++i) {
        NSString *path = payload[i];
        NSString *dir = path.stringByDeletingLastPathComponent;
        NSString *base = [NSString stringWithFormat:@"image-%lu", (unsigned long)i - firstImage];
        NSString *ext = path.pathExtension;
        if (![(@[@"png", @"jpg", @"jpeg", @"gif"]) containsObject:ext] ||
            ![dir.stringByDeletingLastPathComponent isEqualToString:outbox] ||
            dir.lastPathComponent.length != 64 ||
            [dir.lastPathComponent rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"].invertedSet].location != NSNotFound ||
            ![path isEqualToString:[dir stringByAppendingPathComponent:[base stringByAppendingPathExtension:ext]]] ||
            ![dir isEqualToString:payload[firstImage].stringByDeletingLastPathComponent]) return NO;
    }
    return YES;
}

// Only the app-created pipes to the fixed child are used, never caller stdin.
// A broken frame or unknown status ends the channel. Nothing is retried.
static BOOL handleOne(int fromChild, int toChild, NSString *outbox,
                      PermissionQuery permission, DispatchPayload deliver) {
    uint32_t size;
    if (!readExactly(fromChild, &size, sizeof(size))) return NO;
    size = ntohl(size);
    if (!size || size > 512 * 1024) return NO;
    NSMutableData *data = [NSMutableData dataWithLength:size];
    if (!readExactly(fromChild, data.mutableBytes, size)) return NO;
    id payload = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (!validPayload(payload, outbox)) return NO;
    BOOL ok = (checkPermission(NO, permission) == noErr) && deliver(payload);
    char ack = ok ? 'Y' : 'N';
    ssize_t n;
    do { n = write(toChild, &ack, 1); } while (n < 0 && errno == EINTR);
    return n == 1;
}

// Run an isolated interpreter as a child and retain the native app as parent.
static NSTask *queueChild(NSArray<NSString *> *arguments, NSPipe *requests, NSPipe *answers) {
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/python3"];
    task.arguments = [@[@"-I", @"-B", @"-S"] arrayByAddingObjectsFromArray:arguments];
    task.environment = @{@"PATH": @"/usr/bin:/bin", @"LC_CTYPE": @"UTF-8"};
    task.currentDirectoryURL = [NSURL fileURLWithPath:@"/"];
    task.standardInput = answers;
    task.standardOutput = requests;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    return task;
}
