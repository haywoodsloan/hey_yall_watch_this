' What a Roku makes of the app's work, measured on the Roku itself: the app's test mode.
' Nothing here is known until a real Roku runs it. Each step adds a line for the screen:
'
'     bench = BenchNew(curve, site)
'     while bench.Advance() ... show bench.lines ...
'
' A step that fails says so in its line, and the next one still runs.

function BenchNew(curve as object, site as string) as object
    return {
        curve: curve
        site: site
        lines: []
        at: 0
        steps: ["model", "chip", "speed", "keys", "password", "stream", "site"]
        Advance: BenchAdvance
        Model: BenchModel
        Chip: BenchChip
        Speed: BenchSpeed
        Keys: BenchKeys
        Password: BenchPassword
        Stream: BenchStream
        Reach: BenchReach
    }
end function

' Runs the next step. False once there is none left.
function BenchAdvance() as boolean
    if m.at >= m.steps.Count() then return false
    name = m.steps[m.at]
    m.at = m.at + 1
    try
        if name = "model" then
            m.Model()
        else if name = "chip" then
            m.Chip()
        else if name = "speed" then
            m.Speed()
        else if name = "keys" then
            m.Keys()
        else if name = "password" then
            m.Password()
        else if name = "stream" then
            m.Stream()
        else if name = "site" then
            m.Reach()
        end if
    catch thrown
        m.lines.Push("The " + name + " step failed: " + Problem(thrown))
    end try
    return m.at < m.steps.Count()
end function

function BenchYes(answer as dynamic) as string
    if GetInterface(answer, "ifAssociativeArray") <> invalid then
        if GetInterface(answer.result, "ifBoolean") <> invalid then
            if answer.result then return "yes"
        end if
    end if
    return "no"
end function

' Tenths of a second as "1.2 s".
function BenchSeconds(ms as integer) as string
    tenths = (ms + 50) \ 100
    return (tenths \ 10).ToStr() + "." + (tenths mod 10).ToStr() + " s"
end function

sub BenchModel()
    info = CreateObject("roDeviceInfo")
    version = info.GetOSVersion()
    m.lines.Push("Roku " + info.GetModel() + " (" + info.GetModelDisplayName() + "), OS " + version.major + "." + version.minor + "." + version.revision + ", showing " + info.GetVideoMode())
end sub

' What the Roku's chip says it decodes, which is not yet what its player takes from us.
sub BenchChip()
    info = CreateObject("roDeviceInfo")
    avc = BenchYes(info.CanDecodeVideo({Codec: "mpeg4 avc", Profile: "high", Level: "4.2"}))
    hevc = BenchYes(info.CanDecodeVideo({Codec: "hevc", Profile: "main", Level: "5.1"}))
    av1 = BenchYes(info.CanDecodeVideo({Codec: "av1", Profile: "main", Level: "5.1"}))
    opus = BenchYes(info.CanDecodeAudio({Codec: "opus"}))
    m.lines.Push("Its chip decodes H.264 to 1080p60: " + avc + ". HEVC: " + hevc + ". AV1: " + av1 + ". Opus sound: " + opus + ".")
end sub

sub BenchSpeed()
    clock = CreateObject("roTimespan")
    count = 0
    sum = 0
    while clock.TotalMilliseconds() < 250
        for i = 1 to 1000
            sum = sum + i
        end for
        count = count + 1
    end while
    ms = clock.TotalMilliseconds()
    ' A turn of the inner loop is two steps: the sum and the count.
    m.lines.Push("Speed: " + ((count * 2000) \ ms).ToStr() + " thousand simple steps a second.")
end sub

' The arithmetic of a connection: each handshake makes a key pair, shares a secret, and
' checks a signature.
sub BenchKeys()
    clock = CreateObject("roTimespan")
    key = ""
    while not P256ValidKey(m.curve, key)
        key = LCase(RandomBytes(32).ToHexString())
    end while
    started = clock.TotalMilliseconds()
    point = P256Public(m.curve, key)
    made = clock.TotalMilliseconds()
    shared = P256Shared(m.curve, key, point)
    agreed = clock.TotalMilliseconds()
    digest = LCase(Sha256(Utf8("hywt")).ToHexString())
    signature = invalid
    while signature = invalid
        signature = P256Sign(m.curve, key, digest, CertNonce(m.curve))
    end while
    before = clock.TotalMilliseconds()
    good = P256Verify(m.curve, point, digest, signature.r, signature.s)
    checked = clock.TotalMilliseconds()
    line = "Keys for a connection: a key pair " + BenchSeconds(made - started) + ", a shared secret " + BenchSeconds(agreed - made) + ", a signature checked " + BenchSeconds(checked - before) + "."
    if shared = invalid or not good then line = line + " The answers were wrong."
    m.lines.Push(line)
end sub

' A room's password is stretched 200,000 times over. A hundredth of that is timed.
sub BenchPassword()
    clock = CreateObject("roTimespan")
    Pbkdf2(Utf8("a password"), Utf8("hywt/1|ABCDEF"), 2000)
    ms = clock.TotalMilliseconds()
    m.lines.Push("A room's password: about " + BenchSeconds(ms * 100) + " to join.")
end sub

' Opening a stream's pieces, as a watch does it, and one checked piece, as a key box is.
sub BenchStream()
    key = RandomBytes(32)
    body = Join([Bytes("01000000"), RandomBytes(12), RandomBytes(1200), Zeros(16)])
    clock = CreateObject("roTimespan")
    count = 0
    while clock.TotalMilliseconds() < 400
        for i = 1 to 20
            plain = OpenBody(key, invalid, body, false)
        end for
        count = count + 20
    end while
    ms = clock.TotalMilliseconds()
    line = "Opening a stream: " + ((count * 1200 * 8) \ ms).ToStr() + " kilobits a second."
    if plain = invalid then line = "Opening a stream: this Roku's AES would not do it."
    started = clock.TotalMilliseconds()
    OpenBody(key, Bytes("020100"), body, true)
    line = line + " A checked piece: " + (clock.TotalMilliseconds() - started).ToStr() + " ms."
    cipher = CreateObject("roEVPCipher")
    own = "no"
    if cipher.Setup(false, "aes-256-gcm", String(64, "0"), String(24, "0"), 0) = 0 then own = "yes"
    m.lines.Push(line + " Roku's own GCM: " + own + ".")
end sub

' Whether this Roku reaches the site's page, and whether the server takes its socket.
sub BenchReach()
    clock = CreateObject("roTimespan")
    server = SiteServer(m.site)
    if server = "" then
        m.lines.Push("The site: its page could not be read.")
        return
    end if
    read = clock.TotalMilliseconds()
    port = CreateObject("roMessagePort")
    socket = CreateObject("roWebSocket")
    socket.SetMessagePort(port)
    if LCase(Left(server, 4)) = "wss:" then socket.SetCertificatesFile("common:/certs/ca-bundle.crt")
    socket.SetUrl(server)
    socket.AddHeader("Origin", m.site)
    socket.Open(0)
    answer = "gave no answer"
    event = Wait(8000, port)
    if type(event) = "roWebSocketEvent" then
        answer = "turned the socket away"
        if event.GetType() = 1 then answer = "took the socket"
    end if
    socket.Close()
    m.lines.Push("The site: page read in " + BenchSeconds(read) + ", and the server " + answer + " in " + BenchSeconds(clock.TotalMilliseconds() - read) + ".")
end sub
