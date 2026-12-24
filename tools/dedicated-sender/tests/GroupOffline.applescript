-- The test script is composed only of pure handlers and local fixtures.
on run
    set users to {"one@example.invalid", "two@example.invalid"}
    set cases to {{users, true}, {reverse of users, true}, {{}, false}, {{"one@example.invalid"}, false}, {users & {"third@example.invalid"}, false}, {{"one@example.invalid", "one@example.invalid"}, false}, {{"one@example.invalid", "other@example.invalid"}, false}, {{"one@example.invalid", missing value}, false}, {{"one@example.invalid", "two @example.invalid"}, false}, {{"one@example.invalid", "two@example.invalid "}, false}, {{"one@example.invalid", "TWO@example.invalid"}, false}, {missing value, false}}
    repeat with testRow in cases
        if (my samePair(users, item 1 of testRow)) is not (item 2 of testRow) then error "Membership mismatch"
    end repeat
    if my samePair({"+15550100101", "+15550100102"}, {"+15550100101", "+155501001002"}) then error "Not the same phone"
    if my samePair({"x", "x"}, {"x", "x"}) then error "Duplicate approval"
    if not my exactText("#group-v1", "#group-v1") then error "Marker mismatch"
    if (my uniqueKey({"only"})) is not "only" then error "One conversation required"
    repeat with badValue in {{}, {""}, {missing value}, {"one", "two"}}
        set blocked to false
        try
            my uniqueKey(contents of badValue)
        on error
            set blocked to true
        end try
        if not blocked then error "Ambiguous or missing conversation accepted"
    end repeat
    return "Group membership, marker and uniqueness checks passed."
end run
