' H.264 pictures as they come and as a container takes them. The site's pages encode in the
' Annex B form: each unit of a picture after a start code, 00 00 01. Matroska takes each
' unit after its length, and wants the stream's parameter sets up front.

' Where each unit of an Annex B picture lies: a list of {at, size, kind}. The picture is
' `data` from byte `from` on.
'
' The search runs over the bytes as hexadecimal digits, since BrightScript can search a
' string in one call and a byte array only a byte at a time. A picture never holds a start
' code inside a unit, so the only false finds are between two bytes, which are passed over.
function AnnexUnits(data as object, from as integer) as object
    digits = data.ToHexString()
    units = []
    first = -1
    search = from * 2 + 1
    while true
        found = Instr(search, digits, "000001")
        if found = 0 then exit while
        if found mod 2 = 0 then
            search = found + 1
        else
            at = (found - 1) \ 2
            if first >= 0 then AnnexUnit(units, data, first, at)
            first = at + 3
            search = found + 6
        end if
    end while
    if first >= 0 then AnnexUnit(units, data, first, data.Count())
    return units
end function

' Adds the unit from `first` up to `limit`. Zeros after a unit are padding, or the start of
' a longer start code: a unit never ends with one.
sub AnnexUnit(units as object, data as object, first as integer, limit as integer)
    while limit > first
        if data[limit - 1] <> 0 then exit while
        limit = limit - 1
    end while
    if limit > first then units.Push({at: first, size: limit - first, kind: data[first] mod 32})
end sub

' A picture's units, each after its length in four bytes. The delimiter a unit of kind 9
' is, which a container has no use for, is left out.
function AvcSample(data as object, units as object) as object
    out = CreateObject("roByteArray")
    for each unit in units
        if unit.kind <> 9 then
            PutU32(out, unit.size)
            out.Append(data.Slice(unit.at, unit.at + unit.size))
        end if
    end for
    return out
end function

' The parameter sets of a keyframe as a container's track wants them (the AVC decoder
' configuration record), or invalid for a picture that has none.
function AvcRecord(data as object, units as object) as dynamic
    sps = invalid
    pps = invalid
    for each unit in units
        if unit.kind = 7 and sps = invalid then sps = data.Slice(unit.at, unit.at + unit.size)
        if unit.kind = 8 and pps = invalid then pps = data.Slice(unit.at, unit.at + unit.size)
    end for
    if sps = invalid or pps = invalid then return invalid
    if sps.Count() < 4 then return invalid
    out = Bytes("01")
    out.Push(sps[1])
    out.Push(sps[2])
    out.Push(sps[3])
    ' Lengths in four bytes, and one sequence parameter set.
    out.Append(Bytes("ffe1"))
    PutU16(out, sps.Count())
    out.Append(sps)
    out.Push(1)
    PutU16(out, pps.Count())
    out.Append(pps)
    ' The high profiles say their colour format and depths: 4:2:0 in 8 bits is all a
    ' browser makes of a screen.
    profile = sps[1]
    if profile = 100 or profile = 110 or profile = 122 or profile = 244 then out.Append(Bytes("fdf8f800"))
    return out
end function
