-- Handlers before the application boundary are also exercised with offline fixtures.
on exactText(leftValue, rightValue)
    if (class of leftValue) is not text or (class of rightValue) is not text then return false
    if (length of leftValue) is 0 then return false
    return (id of leftValue) is (id of rightValue)
end exactText

on samePair(requested, actual)
    if class of requested is not list or class of actual is not list then return false
    if (count of requested) is not 2 or (count of actual) is not 2 then return false
    set {addrA, addrB} to requested
    set {addrC, addrD} to actual
    if my exactText(addrA, addrB) then return false
    return ((my exactText(addrA, addrC)) and (my exactText(addrB, addrD))) or ((my exactText(addrA, addrD)) and (my exactText(addrB, addrC)))
end samePair

on uniqueKey(candidateKeys)
    if (count of candidateKeys) is not 1 then error "Missing or ambiguous iMessage group"
    set chosenKey to item 1 of candidateKeys
    if not my exactText(chosenKey, chosenKey) then error "Invalid conversation"
    return chosenKey
end uniqueKey

-- Messages boundary. No message bodies, display names or titles are read.
on locateGroup(sourceAccount, requested)
    set candidateKeys to {}
    tell application id "com.apple.MobileSMS"
        set accountChats to get every chat of sourceAccount
        repeat with chatRef in accountChats
            set memberHandles to get handle of every participant of chatRef
            if my samePair(requested, memberHandles) then
                set end of candidateKeys to (get id of chatRef)
            end if
        end repeat
    end tell
    return my uniqueKey(candidateKeys)
end locateGroup

on checkedGroup(chatKey, accountKey, requested)
    tell application id "com.apple.MobileSMS"
        set targetChat to chat id chatKey
        if not my exactText((get id of targetChat), chatKey) then error "Conversation changed"
        set currentAccount to get account of targetChat
        if (get service type of currentAccount) is not iMessage then error "Wrong service"
        if not my exactText((get id of currentAccount), accountKey) then error "Account changed"
        set memberHandles to get handle of every participant of targetChat
        if not my samePair(requested, memberHandles) then error "Group changed"
        return targetChat
    end tell
end checkedGroup

on deliverpayload(argv)
    set groupMode to my exactText(item 1 of argv, "#group-v1")
    if groupMode then
        set requested to items 2 thru 3 of argv
        set textIndex to 4
    else
        set destination to item 1 of argv
        set textIndex to 2
    end if
    set messageText to item textIndex of argv
    set outgoingFiles to {}
    repeat with n from (textIndex + 1) to count of argv
        set end of outgoingFiles to POSIX file (item n of argv)
    end repeat
    with timeout of 45 seconds
        tell application id "com.apple.MobileSMS"
            set senderAccount to first account whose service type is iMessage
            if groupMode then
                set accountKey to get id of senderAccount
                set chatKey to my locateGroup(senderAccount, requested)
                set targetRef to my checkedGroup(chatKey, accountKey, requested)
            else
                set targetRef to participant destination of senderAccount
            end if
            send messageText to targetRef
            repeat with imageRef in outgoingFiles
                set imageToSend to contents of imageRef
                if groupMode then set targetRef to my checkedGroup(chatKey, accountKey, requested)
                send imageToSend to targetRef
            end repeat
        end tell
    end timeout
    return "accepted"
end deliverpayload
