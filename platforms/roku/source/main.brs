' KissPlayer on Roku.
'
' The fourth stack, and the only genuine PORT in this repo besides the Apple
' TV one. Roku has no JavaScript, no MSE and no WebView: BrightScript and
' SceneGraph, with a Video node that parses DASH and does Widevine itself.
' So nothing here shares code with the harness, and what it shares with the
' other clients is contracts/.
'
' Output goes to the debug console on port 8085 (`telnet <roku> 8085`),
' because that is the only console a sideloaded channel has. The lines are
' deliberately the same words in the same order as every other client, so a
' Roku run and an LG run read in one column.

sub Main()
    screen = CreateObject("roSGScreen")
    m.port = CreateObject("roMessagePort")
    screen.setMessagePort(m.port)

    screen.CreateScene("MainScene")
    screen.show()

    while true
        msg = wait(0, m.port)
        if type(msg) = "roSGScreenEvent"
            if msg.isScreenClosed() then return
        end if
    end while
end sub
