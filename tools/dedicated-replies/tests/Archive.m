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
    }
}
