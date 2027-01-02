' Bytes: making, joining, reading, and writing them. A roByteArray does the copying itself
' (Append, Slice), so nothing here goes byte by byte over anything long.
'
' No shift operators and no overflow anywhere in the app: numbers are put together by
' multiplying and taken apart by dividing, which every Roku does the same way.

' Bytes from hexadecimal digits.
function Bytes(hex = "" as string) as object
    out = CreateObject("roByteArray")
    if hex <> "" then out.FromHexString(hex)
    return out
end function

' A text's bytes.
function Utf8(text as string) as object
    out = CreateObject("roByteArray")
    out.FromAsciiString(text)
    return out
end function

' So many zero bytes.
function Zeros(count as integer) as object
    return Bytes(String(count * 2, "0"))
end function

' Several byte arrays as one.
function Join(parts as object) as object
    out = CreateObject("roByteArray")
    for each part in parts
        out.Append(part)
    end for
    return out
end function

' Whether two byte arrays hold the same bytes.
function Same(a as object, b as object) as boolean
    return a.Count() = b.Count() and a.ToHexString() = b.ToHexString()
end function

function FromBase64Url(text as string) as object
    text = text.Replace("-", "+").Replace("_", "/")
    while Len(text) mod 4 <> 0
        text = text + "="
    end while
    out = CreateObject("roByteArray")
    out.FromBase64String(text)
    return out
end function

function ToBase64Url(bytes as object) as string
    return bytes.ToBase64String().Replace("+", "-").Replace("/", "_").Replace("=", "")
end function

' --- Reading ------------------------------------------------------------------------------

function U16(b as object, at as integer) as integer
    return b[at] * 256 + b[at + 1]
end function

function U24(b as object, at as integer) as integer
    return b[at] * 65536 + b[at + 1] * 256 + b[at + 2]
end function

' Four bytes, most significant first, as a number from 0 to 2^32 - 1.
function U32(b as object, at as integer) as longinteger
    return b[at] * 16777216& + b[at + 1] * 65536 + b[at + 2] * 256 + b[at + 3]
end function

' Four bytes, least significant first.
function U32LE(b as object, at as integer) as longinteger
    return b[at + 3] * 16777216& + b[at + 2] * 65536 + b[at + 1] * 256 + b[at]
end function

' Four bytes, most significant first, as the 32-bit integer with those bits (so it is below
' zero when the first bit is set).
function Word(b as object, at as integer) as integer
    high = b[at]
    if high >= 128 then high = high - 256
    return high * 16777216 + b[at + 1] * 65536 + b[at + 2] * 256 + b[at + 3]
end function

' Eight bytes that hold a double, least significant first, as the whole number it holds or
' the one next nearer to zero (1.9 is 1, and -1.9 is -1). A stream's stamps are such: whole
' microseconds, far below the 2^62 this reads up to.
function Float64LE(b as object, at as integer) as longinteger
    high = b[at + 7]
    negative = high >= 128
    if negative then high = high - 128
    exponent = high * 16 + (b[at + 6] \ 16)
    ' Below one, or no number at all.
    if exponent < 1023 or exponent > 1085 then return 0&
    value& = 4503599627370496& + (b[at + 6] mod 16) * 281474976710656& + b[at + 5] * 1099511627776& + b[at + 4] * 4294967296& + b[at + 3] * 16777216& + b[at + 2] * 65536& + b[at + 1] * 256& + b[at]
    shift = 1075 - exponent
    while shift >= 16
        value& = value& \ 65536&
        shift = shift - 16
    end while
    while shift > 0
        value& = value& \ 2&
        shift = shift - 1
    end while
    while shift < 0
        value& = value& * 2&
        shift = shift + 1
    end while
    if negative then value& = -value&
    return value&
end function

' --- Writing ------------------------------------------------------------------------------

sub PutU16(out as object, value as integer)
    out.Push((value \ 256) mod 256)
    out.Push(value mod 256)
end sub

sub PutU24(out as object, value as integer)
    out.Push((value \ 65536) mod 256)
    out.Push((value \ 256) mod 256)
    out.Push(value mod 256)
end sub

' A number from 0 to 2^32 - 1, most significant byte first.
sub PutU32(out as object, value as longinteger)
    a% = (value \ 16777216&) mod 256&
    b% = (value \ 65536&) mod 256&
    c% = (value \ 256&) mod 256&
    d% = value mod 256&
    out.Push(a%)
    out.Push(b%)
    out.Push(c%)
    out.Push(d%)
end sub

' A 32-bit integer's bits, most significant byte first.
sub PutWord(out as object, value as integer)
    wide& = value
    if wide& < 0 then wide& = wide& + 4294967296&
    PutU32(out, wide&)
end sub

' --- Bits ---------------------------------------------------------------------------------

' The exclusive or of two 32-bit integers, which BrightScript has no operator for: the bits
' in either, less the bits in both.
function Xor(a as integer, b as integer) as integer
    return (a or b) - (a and b)
end function
