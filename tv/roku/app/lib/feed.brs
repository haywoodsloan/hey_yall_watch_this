' A watch's stream as Roku's player takes it: a live Matroska stream (mkv.brs) that anyone
' may start reading at any moment. It is told what the watch brings (Config, Picture, and
' Sound, with the time in milliseconds on this Roku's clock), and writes to whoever reads:
' a reader is anything with a number `id`, Write(bytes), and Finish(), given with Join.
'
' A stream is a run of programs, since a player can't be told of a change in the middle of
' one: a new program begins at a keyframe whose parameter sets differ, as another size's
' do. Its readers are let go (Finish), and whoever holds the feed hears
' FeedProgram(feed, number) and starts the player again. A keyframe of the other layer with
' the same parameter sets carries the program on. It may be from a little back in time, as
' a page starts a layer at its last keyframe: those pictures are timed a millisecond apart
' until they pass the newest one, so the player is through them at once.
'
' Live comes first, as on a page. A reader is first given the pictures since the last
' keyframe, which a decoder needs but nobody should watch, timed in the few milliseconds
' before the newest one, so the player is through them at once.
'
' The sharer's page sends only a few of the packets of a silence (encoder.worker.js). A
' player is not trusted to carry on over a gap in the sound, so the feed fills it, with the
' same packet every 20 ms, a little behind the clock.

function FeedNew(hears as object) as object
    return {
        hears: hears
        configs: {}
        program: 0
        layer: -1
        record: ""
        head: invalid
        channels: 0
        base: 0&
        lastMs: -1
        recent: []
        readers: {}
        lastSound: -1&
        soundMs: -1
        soundAt: 0
        quiet: invalid
        counts: {pictures: 0, sounds: 0, filled: 0, waiting: 0}
        Config: FeedConfig
        Picture: FeedPicture
        Sound: FeedSound
        Tick: FeedTick
        Begin: FeedBegin
        Emit: FeedEmit
        Voice: FeedVoice
        Join: FeedJoin
        Leave: FeedLeave
        Close: FeedClose
    }
end function

' A layer's configuration, as the watch gives it.
sub FeedConfig(layer as integer, config as object)
    found = {width: 0, height: 0, channels: 0}
    if IsMap(config.video) then
        if Whole(config.video.width) > 0 then found.width = Whole(config.video.width)
        if Whole(config.video.height) > 0 then found.height = Whole(config.video.height)
    end if
    if IsMap(config.audio) then
        found.channels = 2
        if Whole(config.audio.numberOfChannels) = 1 then found.channels = 1
    end if
    m.configs[layer.ToStr()] = found
end sub

' One picture from the watch: {layer, key, stamp, bytes, at}.
sub FeedPicture(picture as object)
    units = AnnexUnits(picture.bytes, picture.at)
    if picture.key then
        record = AvcRecord(picture.bytes, units)
        if record <> invalid then
            digits = record.ToHexString()
            if m.head = invalid or digits <> m.record then m.Begin(picture, record, digits)
            if m.head <> invalid then m.layer = picture.layer
        end if
    end if
    ' A picture between keyframes of a layer that no program is of: the watch brings that
    ' layer's keyframe first, so this is one that was lost.
    if m.head = invalid or picture.layer <> m.layer then
        m.counts.waiting = m.counts.waiting + 1
        return
    end if
    ms = (picture.stamp - m.base) \ 1000&
    if ms <= m.lastMs then ms = m.lastMs + 1
    m.lastMs = ms
    sample = AvcSample(picture.bytes, units)
    if picture.key then m.recent = []
    m.recent.Push({key: picture.key, sample: sample})
    m.counts.pictures = m.counts.pictures + 1
    m.Emit(MkvBlock(1, ms, picture.key, sample))
end sub

' A new program, from this keyframe on.
sub FeedBegin(picture as object, record as object, digits as string)
    config = m.configs[picture.layer.ToStr()]
    if config = invalid then return
    for each id in m.readers.Keys()
        reader = m.readers[id]
        if reader <> invalid then reader.Finish()
    end for
    m.readers = {}
    m.program = m.program + 1
    m.record = digits
    m.channels = config.channels
    m.head = MkvHead(record, config.width, config.height, config.channels)
    m.base = picture.stamp
    m.lastMs = -1
    m.recent = []
    m.lastSound = -1&
    m.soundMs = -1
    m.quiet = invalid
    m.hears.FeedProgram(m, m.program)
end sub

' One packet of sound from the watch: {stamp, bytes, at}.
sub FeedSound(sound as object, now as integer)
    if m.head = invalid or m.channels = 0 then return
    ' One that came twice, or so late that the fill has covered its time.
    if sound.stamp <= m.lastSound then return
    packet = sound.bytes.Slice(sound.at)
    ' The rest of a silence, up to this packet.
    if m.quiet <> invalid then
        while sound.stamp - m.lastSound > 30000& and sound.stamp - m.lastSound < 5000000&
            m.lastSound = m.lastSound + 20000&
            m.counts.filled = m.counts.filled + 1
            m.Voice(m.lastSound, m.quiet)
        end while
    end if
    m.lastSound = sound.stamp
    m.soundAt = now
    m.quiet = invalid
    if packet.Count() <= 3 then m.quiet = packet
    m.counts.sounds = m.counts.sounds + 1
    m.Voice(sound.stamp, packet)
end sub

' Writes a packet of sound at its time, and never before the one ahead of it.
sub FeedVoice(stamp as longinteger, packet as object)
    if stamp < m.base then return
    ms = (stamp - m.base) \ 1000&
    if ms <= m.soundMs then ms = m.soundMs + 1
    m.soundMs = ms
    m.Emit(MkvBlock(2, ms, true, packet))
end sub

' Fills a silence: while the last packet was one of silence, the same again for every 20 ms
' that passed, kept 60 ms behind the clock, so a packet that comes a little late still finds
' its time free.
sub FeedTick(now as integer)
    if m.quiet = invalid or m.head = invalid then return
    while (now - m.soundAt) > 80
        m.lastSound = m.lastSound + 20000&
        m.soundAt = m.soundAt + 20
        m.counts.filled = m.counts.filled + 1
        m.Voice(m.lastSound, m.quiet)
    end while
end sub

sub FeedEmit(block as object)
    for each id in m.readers.Keys()
        reader = m.readers[id]
        if reader <> invalid then reader.Write(block)
    end for
end sub

' A reader takes the stream up: the head, and then what a decoder needs to show the newest
' picture. False while there is no program to read.
function FeedJoin(reader as object) as boolean
    if m.head = invalid then return false
    reader.Write(m.head)
    count = m.recent.Count()
    if m.lastMs < count - 1 then m.lastMs = count - 1
    for i = 0 to count - 1
        reader.Write(MkvBlock(1, m.lastMs - (count - 1 - i), m.recent[i].key, m.recent[i].sample))
    end for
    m.readers[reader.id.ToStr()] = reader
    return true
end function

sub FeedLeave(reader as object)
    m.readers.Delete(reader.id.ToStr())
end sub

' Ends the feed: its readers are let go.
sub FeedClose()
    for each id in m.readers.Keys()
        reader = m.readers[id]
        if reader <> invalid then reader.Finish()
    end for
    m.readers = {}
    m.head = invalid
    m.hears = invalid
end sub
