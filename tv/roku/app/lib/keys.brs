' The room's cryptography as a Roku does it (web/js/crypto/keys.js and engine/seal.js say
' what each part is for). A Roku only ever joins a room, so this opens boxes and stream
' bodies and seals nothing.

' A password's two values for a room: `auth` for the server, and `kex` for the key exchange.
' The page normalizes the password first (NFKC), which a Roku cannot: a password typed with
' the remote is plain letters and digits, which that leaves as they are.
function PasswordKeys(password as string, room as string) as object
    master = Pbkdf2(Utf8(password), Utf8("hywt/1|" + room), 200000)
    return {
        auth: ToBase64Url(Hkdf(master, Zeros(32), "hywt-auth/1")),
        kex: Hkdf(master, Zeros(32), "hywt-kex/1")
    }
end function

' An open room's `kex`.
function OpenKex() as object
    return Zeros(32)
end function

' So many bytes nobody can guess. A Roku's one source of them is the random part of an
' identifier it makes, 122 bits each, so each 32 bytes is the hash of three.
function RandomBytes(count as integer) as object
    device = CreateObject("roDeviceInfo")
    out = CreateObject("roByteArray")
    while out.Count() < count
        out.Append(Sha256(Utf8(device.GetRandomUUID() + device.GetRandomUUID() + device.GetRandomUUID())))
    end while
    return out.Slice(0, count)
end function

' This member's key pair: `key`, and `pub` as the server takes it, the point uncompressed.
' `shared` keeps the secret with each member it has exchanged with: making one is slow.
function NewIdentity(curve as object, key = "" as string) as object
    while not P256ValidKey(curve, key)
        key = LCase(RandomBytes(32).ToHexString())
    end while
    return {key: key, pub: ToBase64Url(Bytes("04" + P256Public(curve, key))), shared: {}}
end function

' The secret this member shares with the member whose public key is `theirs`, or invalid for
' a key that is no point on the curve.
function SharedWith(curve as object, identity as object, theirs as string) as dynamic
    if not identity.shared.DoesExist(theirs) then
        point = FromBase64Url(theirs)
        if point.Count() <> 65 then return invalid
        if point[0] <> 4 then return invalid
        secret = P256Shared(curve, identity.key, LCase(point.Slice(1).ToHexString()))
        if secret = invalid then return invalid
        identity.shared[theirs] = Bytes(secret)
    end if
    return identity.shared[theirs]
end function

' Opens a key box from member `sender` to this member `receiver`: what it holds, or invalid.
' `kex` salts a join box, and `secrets` (key id to bytes) holds what a rekey box may name.
'
' A box holds {epoch, current, kex, keys}: `kex` in base64, and `keys` as a list of key ids
' and base64 secrets. A key id goes up to 2^32 - 1, so every id here is its decimal digits,
' read off the box's text, and never a number that JSON parsing may have rounded. `order`
' lists the ids as the box does, oldest first.
function OpenBox(curve as object, identity as object, theirs as string, room as string, sender as string, receiver as string, kex as object, secrets as object, text as string) as dynamic
    sealed = FromBase64Url(text)
    if sealed.Count() < 34 then return invalid
    if sealed[0] > 1 then return invalid
    kind = sealed[0]
    salt = kex
    if kind = 1 then salt = secrets[KeyName(U32LE(sealed, 1))]
    if salt = invalid then return invalid
    info = "hywt-box/1|" + room + "|" + sender + "|" + receiver + "|" + kind.ToStr()
    shared = SharedWith(curve, identity, theirs)
    if shared = invalid then return invalid
    plain = GcmOpen(Hkdf(shared, salt, info), sealed.Slice(5, 17), Utf8(info), sealed.Slice(17))
    if plain = invalid then return invalid
    text = plain.ToAsciiString()
    payload = ParseJson(text)
    if type(payload) <> "roAssociativeArray" then return invalid
    out = {epoch: payload.epoch, kex: invalid, current: "", keys: {}, order: []}
    if type(payload.kex) = "roString" or type(payload.kex) = "String" then
        out.kex = CreateObject("roByteArray")
        out.kex.FromBase64String(payload.kex)
    end if
    current = CreateObject("roRegex", Chr(34) + "current" + Chr(34) + ":(\d+)", "").Match(text)
    if current.Count() = 2 then out.current = current[1]
    pairs = CreateObject("roRegex", "\[(\d+)," + Chr(34) + "([A-Za-z0-9+/=]+)" + Chr(34) + "\]", "").MatchAll(text)
    for each pair in pairs
        secret = CreateObject("roByteArray")
        secret.FromBase64String(pair[2])
        if secret.Count() = 32 then
            if not out.keys.DoesExist(pair[1]) then out.order.Push(pair[1])
            out.keys[pair[1]] = secret
        end if
    end for
    return out
end function

' A key id as the name it goes by in a map of keys.
function KeyName(id as longinteger) as string
    return id.ToStr()
end function

' The key a sharer's stream of one kind is sealed with, from one room secret.
function MediaKey(secret as object, kind as string, sharer as string) as object
    return Hkdf(secret, Zeros(32), "hywt-media/1|" + kind + "|" + sharer)
end function

' A stream body is [key id, four bytes, least first][12-byte IV][sealed bytes and tag].

' The name of the key a body is sealed with, or "" for a body too short to be one.
function BodyKey(body as object) as string
    if body.Count() < 32 then return ""
    return KeyName(U32LE(body, 0))
end function

' A body's plain bytes under its key. With `check`, invalid for a body that fails its tag:
' `aad` is the three header bytes the tag binds. Without, the tag goes unchecked, since a
' stream is far more than BrightScript can check (crypto.brs).
function OpenBody(key as object, aad as object, body as object, check as boolean) as dynamic
    if body.Count() < 32 then return invalid
    if check then return GcmOpen(key, body.Slice(4, 16), aad, body.Slice(16))
    return GcmPlain(key, body.Slice(4, 16), body.Slice(16))
end function
