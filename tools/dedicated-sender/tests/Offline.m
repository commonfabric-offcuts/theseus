// A separate executable. No Messages target, service entry or live queue.
// The local AppleScript returns its argument list verbatim.
#import "../Transport.h"
#include <assert.h>

static void permissions(void) {
    for (NSNumber *status in @[@0, @(-1743), @(-1744), @(-600), @(-50)]) {
        __block int prompts = 0;
        PermissionQuery query = ^OSStatus(BOOL ask) {
            if (ask) { ++prompts; return noErr; }
            return status.intValue;
        };
        assert(checkPermission(NO, query) == status.intValue);
        assert(prompts == 0);
        BOOL undecided = status.intValue == errAEEventWouldRequireUserConsent;
        assert(checkPermission(YES, query) == (undecided ? noErr : status.intValue));
        assert(prompts == (int)undecided);
    }
    assert(checkPermission(YES, ^OSStatus(BOOL ask) {
        return ask ? errAEEventNotPermitted : errAEEventWouldRequireUserConsent;
    }) == errAEEventNotPermitted);
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        permissions();
        if (argc == 1) return 0;
        if (argc == 3 && !strcmp(argv[1], "--check-directory")) {
            return privateImageDirectory(argv[2]) ? 0 : 1;
        }
        if (argc == 2 && !strcmp(argv[1], "--outbox-fixture")) {
            NSString *path = imageOutbox();
            if (!path) return 1;
            puts(path.fileSystemRepresentation);
            return 0;
        }
        if (argc == 5 && !strcmp(argv[1], "--child-fixture")) {
            NSString *root = [NSString stringWithUTF8String:argv[3]];
            NSPipe *requests = [NSPipe pipe], *answers = [NSPipe pipe];
            NSTask *child = queueChild(@[[NSString stringWithUTF8String:argv[2]], root,
                [NSString stringWithUTF8String:argv[4]]], requests, answers);
            assert([child launchAndReturnError:nil]);
            __block int calls = 0;
            assert(handleOne(requests.fileHandleForReading.fileDescriptor,
                answers.fileHandleForWriting.fileDescriptor,
                [root stringByAppendingPathComponent:@"local.theseus.imessage.outbox"],
                ^OSStatus(BOOL ask) { assert(!ask); return noErr; },
                ^BOOL(NSArray<NSString *> *payload) {
                    assert(payload.count == 3 && [payload[1] isEqualToString:@"private fixture"]);
                    assert([payload[2].lastPathComponent isEqualToString:@"image-0.png"]);
                    ++calls;
                    return YES;
                }));
            assert(calls == 1);
            [answers.fileHandleForWriting closeFile];
            [child waitUntilExit];
            assert(child.terminationStatus == 0);
            return 0;
        }
        assert(argc == 4);
        NSString *outbox = [NSString stringWithUTF8String:argv[1]];
        int result = atoi(argv[2]);
        int failAt = atoi(argv[3]);
        __block int calls = 0;
        while (YES) {
            @autoreleasepool {
                BOOL more = handleOne(0, 1, outbox, ^OSStatus(BOOL ask) {
                    assert(!ask);
                    return result;
                }, ^BOOL(NSArray<NSString *> *payload) {
                    NSAppleScript *script = [[NSAppleScript alloc] initWithSource:
                        @"on deliverpayload(argv)\nreturn argv\nend deliverpayload"];
                    NSAppleEventDescriptor *echo = invoke(script, payload);
                    assert(echo && echo.numberOfItems == (NSInteger)payload.count);
                    for (NSUInteger i = 0; i < payload.count; ++i) {
                        assert([[echo descriptorAtIndex:i+1].stringValue isEqualToString:payload[i]]);
                    }
                    // Only fixture counts go to stderr, never message content.
                    BOOL group = [payload[0] isEqualToString:@"#group-v1"];
                    if (group) {
                        assert([payload[1] isEqualToString:@"Person@example.test"]);
                        assert([payload[2] isEqualToString:@"+15550100101"]);
                    }
                    fputc(group ? 'G' : 'D', stderr); fflush(stderr);
                    ++calls;
                    return calls != failAt;
                });
                if (!more) break;
            }
        }
    }
    return 0;
}
