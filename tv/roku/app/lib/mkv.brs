' A live Matroska stream: H.264 pictures and Opus sound as Roku's player can take them from
' one address. The stream is written to be read while it grows: a head that says what the
' tracks are, inside a segment of no stated size, and then one small cluster for each
' picture and each sound as it comes, each of a stated size. Nothing is held back to be
' written together, so the stream is never later than what it carries.
'
' Times are in milliseconds. Track 1 is the picture, and track 2 the sound.

' An element: its name (hexadecimal digits), the size of what it holds, and that.
function Ebml(name as string, held as object) as object
    out = Bytes(name)
    EbmlSize(out, held.Count())
    out.Append(held)
    return out
end function

' A size as EBML writes it: in as few bytes as hold it, the first saying how many.
sub EbmlSize(out as object, size as integer)
    if size < 127 then
        out.Push(128 + size)
    else if size < 16383 then
        out.Push(64 + size \ 256)
        out.Push(size mod 256)
    else if size < 2097151 then
        out.Push(32 + size \ 65536)
        out.Push((size \ 256) mod 256)
        out.Push(size mod 256)
    else
        out.Push(16 + size \ 16777216)
        out.Push((size \ 65536) mod 256)
        out.Push((size \ 256) mod 256)
        out.Push(size mod 256)
    end if
end sub

' How many bytes EbmlSize writes for a size.
function EbmlSizeBytes(size as integer) as integer
    if size < 127 then return 1
    if size < 16383 then return 2
    if size < 2097151 then return 3
    return 4
end function

' An element that holds a whole number, in four bytes.
function EbmlNumber(name as string, value as integer) as object
    out = Bytes(name + "84")
    PutU32(out, value)
    return out
end function

' An element that holds text.
function EbmlText(name as string, text as string) as object
    return Ebml(name, Utf8(text))
end function

' The start of a stream: what it is, and its tracks. `record` is the picture's parameter
' sets (AvcRecord in h264.brs), `width` and `height` its size, and `channels` how many the
' sound has, or 0 for a stream with no sound.
function MkvHead(record as object, width as integer, height as integer, channels as integer) as object
    out = Ebml("1a45dfa3", Join([EbmlNumber("4286", 1), EbmlNumber("42f7", 1), EbmlNumber("42f2", 4), EbmlNumber("42f3", 8), EbmlText("4282", "matroska"), EbmlNumber("4287", 4), EbmlNumber("4285", 2)]))
    ' The segment, of a size nobody knows yet.
    out.Append(Bytes("1853806701ffffffffffffff"))
    ' A tick of the stream's clock is a million nanoseconds.
    out.Append(Ebml("1549a966", Join([EbmlNumber("2ad7b1", 1000000), EbmlText("4d80", "hywt"), EbmlText("5741", "hywt")])))
    picture = Join([EbmlNumber("d7", 1), EbmlNumber("73c5", 1), EbmlNumber("83", 1), EbmlNumber("9c", 0), EbmlText("86", "V_MPEG4/ISO/AVC"), Ebml("63a2", record), Ebml("e0", Join([EbmlNumber("b0", width), EbmlNumber("ba", height)]))])
    tracks = Ebml("ae", picture)
    if channels > 0 then
        ' Opus's own head: version 1, nothing to skip, 48,000 samples a second, no gain,
        ' and the plain layout of one or two channels.
        opus = Bytes("4f707573486561640100000080bb0000000000")
        opus[9] = channels
        ' The sound is told at 48,000 a second whatever it was recorded at, as Opus plays
        ' it, and a decoder wants 80 ms of it before a place it jumps to.
        sound = Join([EbmlNumber("d7", 2), EbmlNumber("73c5", 2), EbmlNumber("83", 2), EbmlNumber("9c", 0), EbmlText("86", "A_OPUS"), Ebml("63a2", opus), EbmlNumber("56aa", 0), EbmlNumber("56bb", 80000000), Ebml("e1", Join([Ebml("b5", Bytes("40e7700000000000")), EbmlNumber("9f", channels)]))])
        tracks.Append(Ebml("ae", sound))
    end if
    out.Append(Ebml("1654ae6b", tracks))
    return out
end function

' One picture or sound as a cluster of its own: `track` 1 or 2, its time, whether a decoder
' can start at it, and its bytes. A sound is always such a place.
function MkvBlock(track as integer, ms as integer, key as boolean, sample as object) as object
    ' What the block holds: the track, the time since its cluster's (none), flags, and the
    ' sample. The cluster holds its time, six bytes, and the block.
    inner = 4 + sample.Count()
    out = Bytes("1f43b675")
    EbmlSize(out, 6 + 1 + EbmlSizeBytes(inner) + inner)
    out.Append(Bytes("e784"))
    PutU32(out, ms)
    out.Push(&hA3)
    EbmlSize(out, inner)
    out.Push(128 + track)
    out.Push(0)
    out.Push(0)
    if key then
        out.Push(128)
    else
        out.Push(0)
    end if
    out.Append(sample)
    return out
end function
