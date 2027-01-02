' Where the site is, and through it the server.

function SiteAddress() as string
    return "https://watchthis.mywire.org"
end function

' The server's signaling address. The site's page names its server where that is another
' machine (web/js/config.js reads the same line), and is its own server otherwise. "" where
' the page can't be had.
function SiteServer(site as string) as string
    port = CreateObject("roMessagePort")
    transfer = CreateObject("roUrlTransfer")
    transfer.SetMessagePort(port)
    if LCase(Left(site, 6)) = "https:" then
        transfer.SetCertificatesFile("common:/certs/ca-bundle.crt")
        transfer.InitClientCertificates()
    end if
    transfer.EnableEncodings(true)
    transfer.SetUrl(site + "/")
    if not transfer.AsyncGetToString() then return ""
    event = Wait(10000, port)
    if type(event) <> "roUrlEvent" then
        transfer.AsyncCancel()
        return ""
    end if
    if event.GetResponseCode() <> 200 then return ""
    quote = Chr(34)
    named = CreateObject("roRegex", "<meta name=" + quote + "hywt-server" + quote + " content=" + quote + "(wss?://[^/\s" + quote + "]+)" + quote, "").Match(event.GetString())
    if named.Count() = 2 then return named[1] + "/ws"
    ' http://host is served by ws://host, and https://host by wss://host.
    return "ws" + Mid(site, 5) + "/ws"
end function
