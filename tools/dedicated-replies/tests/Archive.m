// Generate real, synthetic typed streams. The reader itself has no unarchiver.
#import <Foundation/Foundation.h>

int main(void) {
    @autoreleasepool {
        NSString *shortText = @"Eau é 🐶 \nread";
        NSString *longText = [@"Hi" stringByPaddingToLength:180 withString:@"." startingAtIndex:0];
        for (NSString *text in @[shortText, longText]) {
            for (id string in @[[[NSAttributedString alloc] initWithString:text],
                                [[NSMutableAttributedString alloc] initWithString:text]]) {
                NSData *data = [NSArchiver archivedDataWithRootObject:string];
                puts([data base64EncodedStringWithOptions:0].UTF8String);
            }
        }
        for (NSDictionary *attrs in @[
            @{@"__kIMMessagePartAttributeName": @0},
            @{@"__kIMMessagePartAttributeName": @0, @"NSLink": [NSURL URLWithString:@"https://example.invalid"]},
            @{@"__kIMFileTransferGUIDAttributeName": @"file-id"}
        ]) {
            id string = [[NSAttributedString alloc] initWithString:@"Read the link" attributes:attrs];
            NSData *data = [NSArchiver archivedDataWithRootObject:string];
            puts([data base64EncodedStringWithOptions:0].UTF8String);
        }
        for (NSString *key in @[@"NSLink", @"Detector", @"__kIMFileTransferGUIDAttributeName"]) {
            BOOL link = [key isEqualToString:@"NSLink"];
            NSString *text = link ? @"Check https://example.invalid soon" : @"Remind me tomorrow at 5pm";
            NSString *span = link ? @"https://example.invalid" : @"tomorrow at 5pm";
            id value = link ? (id)[NSURL URLWithString:span] : @"marker";
            NSMutableAttributedString *s = [[NSMutableAttributedString alloc] initWithString:text
                attributes:@{@"__kIMMessagePartAttributeName": @0}];
            [s addAttribute:key value:value range:[text rangeOfString:span]];
            for (id string in @[s, [s copy]]) {
                NSData *data = [NSArchiver archivedDataWithRootObject:string];
                puts([data base64EncodedStringWithOptions:0].UTF8String);
            }
        }
        for (NSDictionary *attrs in @[
            @{@"When": [NSDate dateWithTimeIntervalSinceReferenceDate:118.5], @"Part": @0},
            @{@"Part": @0, @"Other": @1, @"Duration": @2.5, @"Flag": @YES},
            @{@"Label": @"shared", @"Title": @"shared"},
            @{@"First": [NSURL URLWithString:@"https://first.invalid"],
              @"Second": [NSURL URLWithString:@"https://second.invalid"]}
        ]) {
            id string = [[NSAttributedString alloc] initWithString:@"Meet tomorrow" attributes:attrs];
            NSData *data = [NSArchiver archivedDataWithRootObject:string];
            puts([data base64EncodedStringWithOptions:0].UTF8String);
        }
        for (NSNumber *number in @[@5000000000LL, @(-5000000000LL)]) {
            NSString *text = @"Meet tomorrow";
            for (NSValue *span in @[[NSValue valueWithRange:NSMakeRange(0, text.length)],
                                    [NSValue valueWithRange:[text rangeOfString:@"tomorrow"]]]) {
                NSMutableAttributedString *s = [[NSMutableAttributedString alloc] initWithString:text];
                [s addAttribute:@"Big" value:number range:span.rangeValue];
                for (id string in @[[s copy], s]) {
                    NSData *data = [NSArchiver archivedDataWithRootObject:string];
                    puts([data base64EncodedStringWithOptions:0].UTF8String);
                }
            }
        }
        for (NSNumber *number in @[@(1ULL << 63), @(UINT64_MAX)]) {
            id s = [[NSAttributedString alloc] initWithString:@"Meet tomorrow" attributes:@{@"Big": number}];
            NSData *data = [NSArchiver archivedDataWithRootObject:s];
            puts([data base64EncodedStringWithOptions:0].UTF8String);
        }
        for (NSString *text in @[@"Look 🐶\uFFFC here\uFFFC", @"\uFFFC\uFFFC", @"report.\uFFFCpdf"]) {
            NSMutableAttributedString *s = [[NSMutableAttributedString alloc] initWithString:text
                attributes:@{@"__kIMMessagePartAttributeName": @0}];
            [s addAttribute:@"__kIMFileTransferGUIDAttributeName" value:@"private-transfer-id"
                      range:[text rangeOfString:@"\uFFFC"]];
            for (id string in @[s, [s copy]]) {
                NSData *data = [NSArchiver archivedDataWithRootObject:string];
                puts([data base64EncodedStringWithOptions:0].UTF8String);
            }
        }
    }
}
