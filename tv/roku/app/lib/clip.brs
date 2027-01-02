' The test clip (pkg:/test/clip.bin, which tv/roku/tools/clip.mjs writes and describes):
' four seconds of picture and sound as a share would bring them, given to a feed round and
' round at the pace a share keeps. It is how the app tries a Roku's player without a room.

' The clip, or invalid where the file is missing or is not one.
function ClipNew(path as string) as dynamic
    data = CreateObject("roByteArray")
    if not data.ReadFile(path) then return invalid
    if data.Count() < 18 then return invalid
    ' "HYWT"
    if data[0] <> 72 or data[1] <> 89 or data[2] <> 87 or data[3] <> 84 then return invalid
    clip = {
        data: data
        width: U16(data, 4)
        height: U16(data, 6)
        channels: data[9]
        length: Word(data, 10)
        items: []
        feed: invalid
        sound: true
        startedAt: 0
        index: 0
        round: 0
        fed: 0
        Play: ClipPlay
        Tick: ClipTick
    }
    at = 18
    for i = 1 to Word(data, 14)
        if at + 9 > data.Count() then return invalid
        size = Word(data, at + 5)
        clip.items.Push({kind: data[at], ms: Word(data, at + 1), at: at + 9, size: size})
        at = at + 9 + size
    end for
    if at <> data.Count() or clip.items.Count() = 0 then return invalid
    return clip
end function

' Starts giving the clip to `feed` from its beginning, with its sound or without.
sub ClipPlay(feed as object, sound as boolean, now as integer)
    m.feed = feed
    m.sound = sound
    m.startedAt = now
    m.index = 0
    m.round = 0
    m.fed = 0
    config = {video: {width: m.width, height: m.height}, audio: invalid}
    if sound then config.audio = {numberOfChannels: m.channels}
    feed.Config(0, config)
end sub

' Gives the feed whatever is due by `now`.
sub ClipTick(now as integer)
    if m.feed = invalid then return
    elapsed = now - m.startedAt
    while true
        item = m.items[m.index]
        due = m.round * m.length + item.ms
        if due > elapsed then return
        ' Microseconds on a sharer's clock, which starts anywhere.
        stamp = 1000000000& + due * 1000&
        piece = m.data.Slice(item.at, item.at + item.size)
        if item.kind = 0 then
            if m.sound then m.feed.Sound({stamp: stamp, bytes: piece, at: 0}, now)
        else
            m.feed.Picture({layer: 0, key: item.kind = 3, stamp: stamp, bytes: piece, at: 0})
        end if
        m.fed = due
        m.index = m.index + 1
        if m.index = m.items.Count() then
            m.index = 0
            m.round = m.round + 1
        end if
    end while
end sub
