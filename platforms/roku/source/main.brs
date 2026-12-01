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

' `args` carries the ECP launch parameters, so a device run can start a
' known item without anybody pressing anything:
'
'   curl -d '' "http://<roku>:8060/launch/dev?item=3"
'
' contracts/demo-layout forbids autostarting a demo - audio from a stream
' nobody chose - and makes exactly one exception, "harness flags for
' unattended device runs". This is that flag. Without it, driving the list
' over ECP is a race against the channel drawing it, which silently plays
' the wrong row and invalidates the measurement.
sub Main(args as dynamic)
    screen = CreateObject("roSGScreen")
    m.port = CreateObject("roMessagePort")
    screen.setMessagePort(m.port)

    scene = screen.CreateScene("MainScene")

    if args <> invalid and args.item <> invalid
        wanted = args.item
        idx% = Val(wanted)
        ' 1-based on the wire because the on-screen list reads 1..n.
        if idx% >= 1 then scene.autoPlay = idx% - 1
    end if

    screen.show()

    while true
        msg = wait(0, m.port)
        if type(msg) = "roSGScreenEvent"
            if msg.isScreenClosed() then return
        end if
    end while
end sub
