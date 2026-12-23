-- A single handler with one list of typed arguments. No dynamic script text.
on deliverpayload(argv)
    set destination to item 1 of argv
    set messageText to item 2 of argv
    set outgoingFiles to {}
    repeat with n from 3 to count of argv
        set end of outgoingFiles to POSIX file (item n of argv)
    end repeat
    with timeout of 45 seconds
        tell application id "com.apple.MobileSMS"
            set senderAccount to first account whose service type is iMessage
            set recipientHandle to participant destination of senderAccount
            send messageText to recipientHandle
            repeat with imageRef in outgoingFiles
                set imageToSend to contents of imageRef
                send imageToSend to recipientHandle
            end repeat
        end tell
    end timeout
    return "accepted"
end deliverpayload
