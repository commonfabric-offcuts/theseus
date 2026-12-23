#import "Transport.h"
#import <Security/Security.h>
#include <pwd.h>
#include <sys/stat.h>
#include <signal.h>

static NSString *const App = @"/Applications/Theseus Messages.app";
static NSString *const Library = @"/Library/TheseusMessages";
static NSString *const Queue = @"/Users/Shared/TheseusMessages";

static BOOL protectedPath(NSString *path, uid_t owner, BOOL directory, mode_t disallowed) {
    struct stat st;
    return lstat(path.fileSystemRepresentation, &st) == 0 && st.st_uid == owner &&
        !(st.st_mode & disallowed) && (directory ? S_ISDIR(st.st_mode) : S_ISREG(st.st_mode));
}

static NSString *senderState(void) {
    uid_t uid = getuid();
    if (!uid || uid != geteuid() || getppid() != 1) return nil;
    struct passwd *user = getpwuid(uid);
    if (!user || !user->pw_dir) return nil;
    NSString *home = [NSString stringWithUTF8String:user->pw_dir];
    NSString *state = [home stringByAppendingPathComponent:@".theseus-messages"];
    if (![NSBundle.mainBundle.bundlePath isEqualToString:App] ||
        ![NSBundle.mainBundle.bundleIdentifier isEqualToString:@"local.theseus.imessage"] ||
        !protectedPath(App, 0, YES, 0022) || !protectedPath(Queue, 0, YES, 0022) ||
        !protectedPath([Queue stringByAppendingPathComponent:@"receipts"], uid, YES, 0022) ||
        !protectedPath(state, uid, YES, 0077)) return nil;
    SecStaticCodeRef code = NULL;
    if (SecStaticCodeCreateWithPath((__bridge CFURLRef)NSBundle.mainBundle.bundleURL,
                                    kSecCSDefaultFlags, &code) != errSecSuccess) return nil;
    OSStatus status = SecStaticCodeCheckValidity(code, kSecCSStrictValidate, NULL);
    CFRelease(code);
    return status == errSecSuccess ? state : nil;
}

static OSStatus messagesPermission(BOOL prompt) {
    static const char bundle[] = "com.apple.MobileSMS";
    AEAddressDesc target = {typeNull, NULL};
    OSStatus status = AECreateDesc(typeApplicationBundleID, bundle, sizeof(bundle)-1, &target);
    if (status != noErr) return status;
    status = AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, prompt);
    AEDisposeDesc(&target);
    return status;
}

static NSString *descriptionFor(OSStatus status) {
    switch (status) {
        case noErr: return @"Messages access is allowed. Check the Theseus Messages switch under System Settings → Privacy & Security → Automation.";
        case errAEEventWouldRequireUserConsent: return @"macOS needs permission for Theseus Messages to control Messages.";
        case errAEEventNotPermitted: return @"Access is blocked. Check System Settings → Privacy & Security → Automation → Theseus Messages → Messages.";
        case procNotFound: return @"Open Messages in the sender login, then reopen Theseus Messages.";
        default: return @"Could not confirm Messages access. Leave the sender paused.";
    }
}

// Finder opens the permission UI only. This code never creates a worker.
static void showPermission(BOOL ask) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        OSStatus status = checkPermission(ask, ^OSStatus(BOOL prompt) { return messagesPermission(prompt); });
        dispatch_async(dispatch_get_main_queue(), ^{
            BOOL offer = !ask && status == errAEEventWouldRequireUserConsent;
            NSAlert *alert = [[NSAlert alloc] init];
            alert.messageText = status == noErr ? @"Messages access allowed" : @"Check Messages access";
            alert.informativeText = [NSString stringWithFormat:@"%@ (%d)\n\nThis check sends nothing and does not start the queue.", descriptionFor(status), (int)status];
            [alert addButtonWithTitle:@"Close"];
            if (offer) [alert addButtonWithTitle:@"Request Permission"];
            [NSApp activateIgnoringOtherApps:YES];
            if ([alert runModal] == NSAlertSecondButtonReturn && offer) showPermission(YES);
            else exit(status == noErr ? 0 : 1);
        });
    });
}

static BOOL startWorker(NSString *state) {
    if (!protectedPath(Library, 0, YES, 0022)) return NO;
    for (NSString *file in @[@"imessage_bridge.py", @"imessage_spool.py", @"imessage_helper.py"]) {
        if (!protectedPath([Library stringByAppendingPathComponent:file], 0, NO, 0022)) return NO;
    }
    NSURL *resource = [NSBundle.mainBundle URLForResource:@"Deliver" withExtension:@"scpt"];
    if (!resource) return NO;
    NSPipe *requests = [NSPipe pipe], *answers = [NSPipe pipe];
    NSTask *task = queueChild(@[[Library stringByAppendingPathComponent:@"imessage_bridge.py"]],
                              requests, answers);
    if (![task launchAndReturnError:nil]) return NO;
    NSString *outbox = [state stringByAppendingPathComponent:@"outbox"];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        int input = requests.fileHandleForReading.fileDescriptor;
        int output = answers.fileHandleForWriting.fileDescriptor;
        while (task.isRunning) {
            @autoreleasepool {
                BOOL more = handleOne(input, output, outbox, ^OSStatus(BOOL prompt) {
                    // A hung permission call or script must not leave a reusable channel.
                    alarm(55);
                    return messagesPermission(prompt);
                }, ^BOOL(NSArray<NSString *> *payload) {
                    __block BOOL accepted = NO;
                    dispatch_sync(dispatch_get_main_queue(), ^{
                        @autoreleasepool {
                            if (!task.isRunning) return;
                            NSAppleScript *script = [[NSAppleScript alloc] initWithContentsOfURL:resource error:nil];
                            accepted = [invoke(script, payload).stringValue isEqualToString:@"accepted"];
                        }
                    });
                    return accepted;
                });
                alarm(0);
                if (!more) break;
            }
        }
        [answers.fileHandleForWriting closeFile];
        [requests.fileHandleForReading closeFile];
        if (task.isRunning) [task terminate];
        exit(1);
    });
    return YES;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        BOOL serve = argc == 2 && !strcmp(argv[1], "--serve");
        BOOL status = argc == 2 && !strcmp(argv[1], "--status");
        if (argc != 1 && !serve && !status) return 64;
        NSString *state = senderState();
        if (!state) {
            if (argc == 1 && getuid() != 0) {
                [NSApplication sharedApplication];
                NSAlert *alert = [NSAlert new];
                alert.messageText = @"Sender setup is incomplete";
                alert.informativeText = @"Open the installed app from Applications in the configured Messages login. Ask the operator to check the installation if this persists. Nothing was sent.";
                [alert runModal];
            } else {
                fprintf(stderr, "Use the installed app through LaunchServices or launchd in the configured sender login.\n");
            }
            return 77;
        }
        signal(SIGPIPE, SIG_IGN);
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        if (serve) {
            if (!startWorker(state)) return 78;
        } else if (status) {
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                OSStatus result = messagesPermission(NO);
                fprintf(stdout, "Messages Automation (%d)\n", (int)result);
                exit(result == noErr ? 0 : 1);
            });
        } else {
            showPermission(NO);
        }
        [NSApp run];
    }
    return 1;
}
