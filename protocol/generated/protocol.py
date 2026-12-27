# Generated from protocol/protocol.json — do not edit by hand.
# Run `npm run gen-protocol` in church-media-server after changing the spec.

from __future__ import annotations

from enum import Enum
from typing import Literal, TypedDict

"""
The server is modelled as a device that describes itself: it exposes
attributes (state you read and write), commands (actions you invoke), and one
event carrying whatever changed. The architecture is borrowed from hardware
buses like PCI — enumerate the device, discover what it supports, access
everything the same way — but the vocabulary is the device-model one
(attribute/command/event) rather than literal registers, because these are
named slots, not addressed words.
"""

PROTOCOL_VERSION = 3


class PlaybackState(str, Enum):
    """Whether the audio deck is sounding"""
    PAUSED = "paused"
    PLAYING = "playing"


class MuteState(str, Enum):
    """Whether output is muted"""
    UNMUTED = "unmuted"
    MUTED = "muted"


class Access(str, Enum):
    """How an attribute may be used"""
    READ_ONLY = "ro"
    READ_WRITE = "rw"


class Permission(str, Enum):
    """Who may write an attribute or invoke a command"""
    ANY = "any"
    ADMIN = "admin"


class RejectReason(str, Enum):
    """
    Why a write or invoke was refused. Sent only to the client that issued it,
    so it can explain itself instead of appearing to do nothing.
    """
    UNKNOWN_TARGET = "unknownTarget"
    NOT_WRITABLE = "notWritable"
    INVALID_VALUE = "invalidValue"
    INVALID_PASSWORD = "invalidPassword"
    NOT_ADMIN = "notAdmin"
    ADMIN_LOCKED = "adminLocked"
    ADMIN_UNLOCKED = "adminUnlocked"
    DEVICE_BUSY = "deviceBusy"
    UNKNOWN_TRACK = "unknownTrack"
    UNKNOWN_FLOW = "unknownFlow"
    FLOW_ACTIVE = "flowActive"
    NO_FLOW = "noFlow"
    WINDOW_PASSED = "windowPassed"
    MUSIC_OUTSIDE_LOCK = "musicOutsideLock"
    DECK_SONG = "deckSong"
    TRACK_IN_USE = "trackInUse"
    UNKNOWN_UPLOAD = "unknownUpload"
    TITLE_TAKEN = "titleTaken"
    TOO_LARGE = "tooLarge"
    FETCH_FAILED = "fetchFailed"
    FETCH_BUSY = "fetchBusy"
    CONSOLE_HELD = "consoleHeld"
    CONSOLE_SILENT = "consoleSilent"
    LEVEL_MATCHING = "levelMatching"
    DECK_PLAYING = "deckPlaying"
    DECK_MUTED = "deckMuted"
    NOT_MEASURING = "notMeasuring"
    OUT_OF_REACH = "outOfReach"
    NOTICE_TRACK = "noticeTrack"
    NOTICE_MISSING = "noticeMissing"
    COUNTDOWN_OUTSIDE_LOCK = "countdownOutsideLock"
    COUNTDOWN_OVERLAPS_MUSIC = "countdownOverlapsMusic"
    NOTICES_OVERLAP = "noticesOverlap"
    COUNTDOWN_UNDERWAY = "countdownUnderway"
    DEVICE_CONNECTED = "deviceConnected"
    PROTOCOL_MISMATCH = "protocolMismatch"


class LevelFailure(str, Enum):
    """
    Why a level measurement ended without an answer. Nothing about the track
    was changed, and the deck and the desk were put back.
    """
    STOPPED = "stopped"
    GATE_RELEASED = "gateReleased"
    DECK_TAKEN = "deckTaken"
    DECK_FAILED = "deckFailed"
    DESK_MOVED = "deskMoved"
    DESK_SILENT = "deskSilent"
    DESK_HELD = "deskHeld"
    NO_SIGNAL = "noSignal"


class LevelStage(str, Enum):
    """Where a running level measurement has got to"""
    SETTING_DESK = "settingDesk"
    PLAYING = "playing"


class DeskUser(str, Enum):
    """What the server has set part of the X32 aside for"""
    COUNTDOWN = "countdown"
    LEVEL_MATCH = "levelMatch"
    RESTART = "restart"


class Song(TypedDict):
    """
    A song a user can select and leave looping. The server names these, so
    renaming one — or adding another — needs no client release.
    """
    id: str  # Value to write to the song attribute
    title: str  # Human-readable name to show


class Contact(TypedDict):
    """
    Who to call when this server is not working. Configured on the server, for
    the same reason song titles are: the person responsible changes far more
    often than the clients do, and nobody should need a release to print a new
    number.
    """
    name: str  # Person responsible for this server
    phone: str  # Number to call, already formatted for display


# One weekly stretch of church time a contact is on duty for.
ContactHours = TypedDict("ContactHours", {
    "weekday": "str",  # The day it starts on: mon, tue, wed, thu, fri, sat, sun
    "from": "str",  # Wall-clock start, HH:MM
    "until": "str",  # Wall-clock end, HH:MM. At or before from is the next day; the same as from is refused.
})


class ServiceContact(TypedDict):
    """The contact for one service, such as 수요예배."""
    id: str  # Stable identifier, chosen by whoever adds it; anything but lead
    role: str  # What they are the contact for, 1 to 20 characters, no two the same
    person: ContactPerson
    hours: list[ContactHours]  # When they are on duty by themselves. Empty means only when chosen by hand.


class ContactSetup(TypedDict):
    """
    Everyone a client may tell the user to call. The lead (총괄) is a field of
    its own because there is always one: on duty whenever nobody else is.
    """
    lead: Contact
    services: list[ServiceContact]  # The others, in the order to show them, at most 20. No two may be on duty at one time.


class ContactOnDuty(TypedDict):
    """Who to call right now."""
    id: str  # lead, or a service contact's id
    role: str  # 총괄, or the service contact's role
    name: str
    phone: str
    chosen: ContactChosen


class FlowLock(TypedDict):
    """
    The window a flow holds the admin gate for. Every flow has one: a run that
    plays music while the panel is still open lets the tablet take the deck
    out from under it, so the gate is not something a caller can decline.
    """
    at: str  # Instant to engage the lock. Already past means immediately.
    until: str  # Instant to release it. Must be after at, and must cover every part.


class Track(TypedDict):
    """A playable library entry. File paths never leave the server."""
    id: str  # Stable identifier used by startFlow
    title: str  # Human-readable name
    durationSec: float  # Length in seconds, measured from the file
    volume: float  # The level it sounds at, 0-100. One setting serving three uses: what a song returns to when it is chosen, what a library track is put on at, and what a flow editor offers when this track joins a service. A flow carries its own level for every track it plays, so changing this never rewrites a service already written.
    role: TrackRole  # Music, or a countdown's count or one of its notices. A countdown track is never put on the deck or used in a flow's music, and it is not renamed or deleted (noticeTrack); its level is set like any track's, and is how loud the band hears it.


class ScheduledTrack(TypedDict):
    """
    One track in a flow's music sequence, with the level it plays at. The
    level is always given: an editor starts it at the track's own volume and
    the person can lower or raise it there, so what a flow will sound like is
    decided when it is written rather than inherited from whatever the panel
    was left at.
    """
    id: str  # Track id from the tracks attribute
    volume: float  # Level for this track in this flow, 0-100


class ScheduleLock(TypedDict):
    """
    The window a scheduled flow holds the gate for, as a weekly entry states
    it.
    """
    at: str  # HH:MM or HH:MM:SS, church time
    until: ScheduleUntil  # When it opens again


class ScheduleEntry(TypedDict):
    """
    One flow on the weekly calendar. A definition, not a run: editing it never
    touches a run already in flight, because the runner was handed a copy when
    it started.
    """
    id: str  # Stable identifier, chosen by whoever wrote the entry
    name: str  # Display name, e.g. '수요 예배'
    weekdays: list[str]  # Which days it may run: mon, tue, wed, thu, fri, sat, sun. At least one.
    autoStart: bool  # Whether it starts without anybody approving it. Dangerous on purpose: an unattended service still needs its music.
    lock: ScheduleLock  # The gate window. Every flow has one.
    parts: list[SchedulePart]  # What it does besides holding the gate. Empty for a lock-only flow; at most one of each kind.


class FlowTrack(TypedDict):
    """Which track of a flow is sounding right now"""
    title: str
    index: float  # 1-based position in the sequence
    total: float


class ConsoleInput(TypedDict):
    """
    One input this server drives, as the desk last answered for it. A client
    draws one control per entry using the label it is given — how many inputs
    there are and what they are called belongs to the building, not to any
    app, so rewiring or renaming one is a server change alone. An input may
    cover several console channels: switching it on drives all of them, while
    the reading follows the first.
    """
    id: str  # Value to pass to enableConsoleInput
    label: str  # What to call it on screen, e.g. '목사님 마이크'
    nominalDb: float  # Where this input is meant to sit, in decibels — the level enableConsoleInput puts it back to, unless it is adjustable. Marked on a meter, it shows at a glance that a fader has been moved by hand.
    strips: list[str]  # The X32 strips it drives, named as deskUse names them, so a screen can mark it while the server holds one of them
    adjustable: bool  # Whether a person may set its level with setConsoleInputLevel. A screen draws a control for the level only where this is true; the others are only switched on, back at nominalDb
    state: ConsoleRead


class DeskSetting(TypedDict):
    """
    One setting on the X32, named as the desk itself names it, so a person
    standing at it can find it. The server names each address it touches once,
    here, rather than every client learning OSC.
    """
    strip: str  # The strip, as the desk or the room calls it: 'Aux 5', 'Ch 7', 'Main LR', or a room's own name such as 'AuxMix' for bus 8
    setting: str  # What on that strip: 'Mute', 'Fader', 'Main LR', 'Mono', 'Bus 3 Send', 'Matrix 2 Send', 'Mute Group', 'DCA'. Empty when the strip is the setting itself, as a mute group is.


class DeskMove(TypedDict):
    """
    A setting the server was holding that someone else moved, at the desk or
    from another app, and when it was first seen moved
    """
    strip: str
    setting: str
    at: str  # Instant it was first seen moved


class DeskNote(TypedDict):
    """
    What someone moved while the server held the desk, kept after the server
    put it back, until a person sets it aside with dismissDeskNote. Kept
    across restarts: it is the record that the room's desk was touched in the
    middle of something.
    """
    id: str  # Value to pass to dismissDeskNote
    at: str  # Instant the desk was put back
    by: DeskUser
    moved: list[DeskMove]  # What was moved, each put back to what it held before the server set it aside


class DeskUse(TypedDict):
    """
    What the server is doing with the X32 for itself, and what it keeps from
    earlier.
    """
    holds: list[DeskHold]  # What it holds right now. Empty when it holds nothing.
    notes: list[DeskNote]  # Records of moves it has put back, oldest first. Empty when there are none.


class KnownDevice(TypedDict):
    """
    A device that has connected to this server, like a router's list of
    clients: one entry per key for a device that proved it holds one, and per
    name for one without — a device that gave a key but did not prove it
    included.
    """
    id: str  # Which device this is: 'key:' and the first 16 hex of its public key's SHA-256 for a device with a key, 'name:' and its name for one without. Value to pass to grantDeviceAdmin, revokeDeviceAdmin and forgetDevice.
    name: str  # The name it gave at hello, e.g. 'Pro14' or '관리자 웹'
    hasKey: bool  # Whether it proved a key: only such a device can be granted admin, since a name is only what a device says about itself
    admin: bool  # Whether an admin granted it admin rights, which it holds from each connection's proof on
    address: str  # The network address it last connected from
    firstSeen: str  # Instant it first connected
    lastSeen: str  # Instant it last connected or left
    connected: bool  # Whether it is connected now
    showsChat: bool  # Whether it said at its last hello that it shows its person the chat: only such a device can be written to with sendChatTo, since anywhere else the message would never be read


class ChatThread(TypedDict):
    """
    What one device and the broadcast room have written to each other, oldest
    first, never empty.
    """
    device: str  # Device id, as in the devices attribute. Value to pass to sendChatTo, confirmChat and dismissChat.
    name: str  # The device's name when the last message was written
    offDashboard: bool  # Whether a person took it off the dashboard with dismissChat. False again once the device writes something new; the broadcast room writing leaves it as it is.
    messages: list[ChatMessage]


class AppVersions(TypedDict):
    """The panel app's version for each device it is made for."""
    phone: AppVersion  # What GET /apk/phone hands out
    tablet: AppVersion  # What GET /apk/tablet hands out


class CountdownBus(TypedDict):
    """One X32 bus a countdown may be heard on, and whether it is."""
    bus: float  # The bus's number on the X32, the value to pass to setCountdownBuses
    label: str  # What the room calls it, as deskUse names it: 'AuxMix' for bus 8, 'Drums Mixer' for bus 6
    on: bool  # Whether a countdown goes to it


class VolumeMove(TypedDict):
    """
    A volume move: to a level over a stretch of time, the way a hand slides a
    fader. The level changes evenly along the volume's own 0-100 scale, which
    is the fader's shape.
    """
    to: float  # The level it ends at, 0-100, a whole number
    overMs: float  # How long the move takes, in milliseconds, 0 to 60000; 0 is at once


class ContactPersonUnset(TypedDict):
    """
    Not given yet. Nobody can be called, so the lead is on duty through these
    hours.
    """
    kind: Literal["unset"]


class ContactPersonKnown(TypedDict):
    """Somebody to call"""
    kind: Literal["known"]
    name: str  # 1 to 20 characters
    phone: str  # 1 to 20 characters: digits, spaces, hyphens, brackets or a plus, shown as given


"""Who a service's contact is."""
ContactPerson = ContactPersonUnset | ContactPersonKnown


class ContactChosenHours(TypedDict):
    """By the hours: a service's contact in theirs, the lead outside them"""
    kind: Literal["hours"]


class ContactChosenHand(TypedDict):
    """An admin chose them with chooseContact"""
    kind: Literal["hand"]
    until: str  # Instant the hours take over again: the next time anybody's open or close


"""How the contact on duty came to be."""
ContactChosen = ContactChosenHours | ContactChosenHand


class DeskHoldHolding(TypedDict):
    """
    In use. A person at the desk should leave these strips alone until it
    ends.
    """
    phase: Literal["holding"]
    by: DeskUser
    since: str  # Instant it set them aside
    strips: list[str]  # The strips it changed, as the desk or the room calls them, in the desk's own order: inputs first, outputs last
    moved: list[DeskMove]  # What someone moved since. Empty when nobody did.


class DeskHoldWaiting(TypedDict):
    """
    Finished, but the desk did not take some old values back, most likely
    because it is switched off or out of reach. Tried again every few seconds
    until it does.
    """
    phase: Literal["waiting"]
    by: DeskUser
    since: str
    strips: list[str]
    moved: list[DeskMove]
    unrestored: list[DeskSetting]  # What is not back yet, strip by strip in the desk's order


"""
One part of the X32 the server has set aside: while it uses it, and if the
desk did not take its old values back when it finished, until it does. Every
setting it changed goes back to what it held before, whatever anyone moved
meanwhile.
"""
DeskHold = DeskHoldHolding | DeskHoldWaiting


class AppVersionUnknown(TypedDict):
    """
    The APK could not be read: the file server is out of reach, or has none. A
    client says nothing about updating.
    """
    kind: Literal["unknown"]


class AppVersionKnown(TypedDict):
    """The version the APK states"""
    kind: Literal["known"]
    versionCode: float  # The number Android orders releases by. An app whose own is lower has an update waiting.
    versionName: str  # What to show a person, e.g. '1.5.1'


"""One APK's version, or that the server cannot tell."""
AppVersion = AppVersionUnknown | AppVersionKnown


class TrackRoleMusic(TypedDict):
    """Played by the panel, by a person, or as a flow's music."""
    kind: Literal["music"]


class TrackRoleCount(TypedDict):
    """The count: 카운트다운을 시작합니다, then 10 to 1, ending at zero. One in the library."""
    kind: Literal["count"]


class TrackRoleNotice(TypedDict):
    """An announcement ahead of the count, such as 1분 남았습니다."""
    kind: Literal["notice"]
    beforeSec: float  # How many seconds before zero it starts: a whole number above 0, one track per number.


"""
What a track is for. Music is what people and a flow's music play. A
countdown's count and its notices are the server's to play, inside a flow; the
player never puts one on. Which notices a countdown can have is whichever
notice tracks the library holds, so adding one is a track, not a release.
"""
TrackRole = TrackRoleMusic | TrackRoleCount | TrackRoleNotice


class ScheduleUntilMusic(TypedDict):
    """
    With the last sound: the music, or a countdown that ends after it. The
    usual case, and only valid on an entry that has a music or a countdown
    part.
    """
    kind: Literal["music"]


class ScheduleUntilClock(TypedDict):
    """
    At a time of its own — for an entry that holds the gate over something
    other than music.
    """
    kind: Literal["clock"]
    at: str  # HH:MM or HH:MM:SS, church time


"""
When a scheduled flow's gate opens again. Written as an intent rather than a
copied time, so moving the music moves the gate with it.
"""
ScheduleUntil = ScheduleUntilMusic | ScheduleUntilClock


# Written on the device.
ChatMessageDevice = TypedDict("ChatMessageDevice", {
    "from": Literal["device"],
    "id": "str",  # The id the device sent it under
    "text": "str",
    "at": "str",  # Instant it reached the server
    "confirmed": "bool",  # Whether the broadcast room has read it: a screen there had the conversation open (confirmChat), or wrote back
})


# Written in the broadcast room, on any admin's screen.
ChatMessageRoom = TypedDict("ChatMessageRoom", {
    "from": Literal["room"],
    "id": "str",  # The id the screen sent it under
    "text": "str",
    "at": "str",  # Instant it reached the server
    "confirmed": "bool",  # Whether the device has read it: it had the conversation open (confirmOwnChat). Stays false for an app that does not say
})


"""One message between a device and the broadcast room."""
ChatMessage = ChatMessageDevice | ChatMessageRoom


class OwnChatUnidentified(TypedDict):
    """
    This connection has not proved a device key, so the server cannot tell
    whose messages it may see. sendChat is refused. A device that gave a key
    gets its thread as soon as proveDevice succeeds.
    """
    kind: Literal["unidentified"]


class OwnChatThread(TypedDict):
    """
    The device's messages, oldest first; an empty list is a device that has
    written and been written nothing.
    """
    kind: Literal["thread"]
    messages: list[ChatMessage]


"""This connection's own chat with the broadcast room."""
OwnChat = OwnChatUnidentified | OwnChatThread


class RoomChatNotAdmin(TypedDict):
    """
    This connection is not an admin's, and other devices' messages are not
    shown to it.
    """
    kind: Literal["notAdmin"]


class RoomChatThreads(TypedDict):
    """One thread per device that has messages, the one written in last first."""
    kind: Literal["threads"]
    threads: list[ChatThread]


"""Every device's chat, as the broadcast room sees it."""
RoomChat = RoomChatNotAdmin | RoomChatThreads


class MusicEndUndecided(TypedDict):
    """
    Nobody has said. With loop on this is the one to warn about: repeating
    audio has no end of its own, so the music runs until the gate lapses and
    takes it down — which nobody asked for.
    """
    kind: Literal["undecided"]


class MusicEndWithHold(TypedDict):
    """
    Until the gate lapses, chosen deliberately. Same behaviour as undecided,
    and no warning: somebody said so.
    """
    kind: Literal["withHold"]


class MusicEndAt(TypedDict):
    """
    Stops at this instant. The gate will not lapse before it — music that was
    given an end gets to reach it.
    """
    kind: Literal["at"]
    at: str  # Church-time instant, no more than an hour ahead


"""
When the music an admin put on should stop. Three states rather than an
instant that may be absent, because 'nobody has said' and 'it runs until the
gate lapses' are different things, and only the first is worth warning about.
"""
MusicEnd = MusicEndUndecided | MusicEndWithHold | MusicEndAt


class DeadlineNone(TypedDict):
    """Nothing is due"""
    kind: Literal["none"]


class DeadlineAt(TypedDict):
    """Due at this instant"""
    kind: Literal["at"]
    at: str  # Church-time instant


"""
An instant something is due to happen at, or the fact that nothing is. A union
rather than a nullable instant, for the same reason as everywhere else here:
'nothing is scheduled' is a state worth naming.
"""
Deadline = DeadlineNone | DeadlineAt


class SchedulePartMusic(TypedDict):
    """Play these tracks in order so the last one finishes at endsAt."""
    kind: Literal["music"]
    tracks: list[ScheduledTrack]  # The tracks in play order, each with the level it plays at
    endsAt: str  # HH:MM or HH:MM:SS, church time. Seconds are allowed because track lengths are not whole minutes.


class SchedulePartCountdown(TypedDict):
    """
    Count down to a moment, on the band's ears alone. Everything as in
    FlowPart's countdown.
    """
    kind: Literal["countdown"]
    at: str  # HH:MM or HH:MM:SS, church time: when the count reaches zero
    notices: list[float]  # The notices ahead of the count, each as the beforeSec of a notice track. Empty for the count alone; each number at most once.


"""
One thing a scheduled flow does, in the calendar's own vocabulary. The same
kinds as FlowPart, but the times are wall-clock rather than instants: a weekly
entry says 19:30, and which 19:30 is decided when it starts.
"""
SchedulePart = SchedulePartMusic | SchedulePartCountdown


class TrackSourceUpload(TypedDict):
    """An mp3 already sent to POST /uploads"""
    kind: Literal["upload"]
    upload: str  # The id POST /uploads answered with. Good once, and for ten minutes.


class TrackSourceYoutube(TypedDict):
    """
    A YouTube video, whose audio the server fetches itself as an mp3. One
    video, never a playlist.
    """
    kind: Literal["youtube"]
    url: str  # A youtube.com or youtu.be address


"""
Where the audio for a new track comes from. A new way of bringing audio in is
a new kind here rather than a new command.
"""
TrackSource = TrackSourceUpload | TrackSourceYoutube


class TrackFetchIdle(TypedDict):
    """Nothing is being fetched"""
    kind: Literal["idle"]


class TrackFetchFetching(TypedDict):
    """A video's audio is on its way"""
    kind: Literal["fetching"]
    title: str  # The title the track will have
    progress: FetchProgress  # How far it has got


"""
What the server is fetching from outside to make a track. Fetching takes
minutes where an upload takes a moment, so it is state: every screen can say
that a track is on its way.
"""
TrackFetch = TrackFetchIdle | TrackFetchFetching


class LevelSpanWhole(TypedDict):
    """From its start to its end"""
    kind: Literal["whole"]


class LevelSpanFirst(TypedDict):
    """From its start, for this long"""
    kind: Literal["first"]
    sec: float  # How long, in seconds. More than zero; longer than the track is the whole track.


"""
How much of a track a level measurement plays. The whole track is the full
answer; the front of a long one that keeps repeating itself is the same answer
sooner.
"""
LevelSpan = LevelSpanWhole | LevelSpanFirst


class LevelMeterOutput(TypedDict):
    """
    The music player's own output: every way out of it is shut on the desk and
    read back — the main, the mono and all sixteen buses, AuxMix included,
    whatever each send's tap — then its strip muted too, and its input meter
    read, which the desk takes before the mute and the fader. Nobody hears it,
    the band included.
    """
    kind: Literal["output"]


class LevelMeterMain(TypedDict):
    """
    What the main output carries: the main LR strip's meter before its fader
    and mute, plus the main fader's gain read as it starts — what the main
    meter by the desk's screen shows with the main on. The desk is otherwise
    left as it is.
    """
    kind: Literal["main"]
    mute: bool  # Switch the main off while it runs, so the room does not hear it, and put it back after. Without, the room hears the measurement.


"""
Which meter a level measurement reads, chosen before it starts and kept until
it ends.
"""
LevelMeter = LevelMeterOutput | LevelMeterMain


class LevelAnswerNone(TypedDict):
    """Nothing loud enough to count has been heard yet"""
    kind: Literal["none"]


class LevelAnswerReachable(TypedDict):
    """The target needs a level the deck has, 1 to 100"""
    kind: Literal["reachable"]
    averageDb: float  # The average the meter read at volumeBefore, one decimal
    volumeAfter: float  # The level that lands the average on the target


class LevelAnswerOutOfReach(TypedDict):
    """
    The target needs a level the deck does not have — over 100, or under 1 —
    so it cannot be applied
    """
    kind: Literal["outOfReach"]
    averageDb: float  # The average the meter read at volumeBefore, one decimal
    volumeNeeded: float  # The level the target would take, one decimal


"""
What a measurement has come to so far: the average the meter read, and the
level that average says the track needs.
"""
LevelAnswer = LevelAnswerNone | LevelAnswerReachable | LevelAnswerOutOfReach


class LevelMatchIdle(TypedDict):
    """No measurement is running, paused or waiting to be applied"""
    phase: Literal["idle"]


class LevelMatchMeasuring(TypedDict):
    """A track is being measured. Sent once a second while it runs."""
    phase: Literal["measuring"]
    track: str  # Track id
    meter: LevelMeter  # The meter being read
    targetDb: float  # The average it was asked to land on, in dB under the desk's full scale
    stage: LevelStage  # Setting the desk, or playing the track
    elapsedSec: float  # How much has been played, whole seconds
    totalSec: float  # How much will be played, in seconds
    levelDb: float  # What the meter has read over the last few seconds, in dB under full scale, one decimal. Silence reads -120.
    averageDb: float  # The average so far, gated the way the answer will be, in dB under full scale, one decimal. Reads -120 until there is one.


class LevelMatchPaused(TypedDict):
    """
    Stopped part-way by stopLevelMatch. The track is stopped where it was, and
    the deck and the desk are still as the measurement set them: it can go on
    from here (resumeLevelMatch), be applied as it is (applyLevelMatch), or be
    set aside (cancelLevelMatch). Nothing has been changed yet.
    """
    phase: Literal["paused"]
    track: str  # Track id
    meter: LevelMeter  # The meter being read
    targetDb: float  # The average it was asked to land on
    elapsedSec: float  # How much has been played, whole seconds
    totalSec: float  # How much the whole would play, in seconds
    volumeBefore: float  # The level it is being measured at, which the track still has
    answer: LevelAnswer  # What the part played so far comes to


class LevelMatchMeasured(TypedDict):
    """
    Played to the end, and the deck and the desk are put back. Nothing has
    been changed yet: the answer is applied by applyLevelMatch or set aside by
    cancelLevelMatch.
    """
    phase: Literal["measured"]
    track: str  # Track id
    meter: LevelMeter  # The meter it was read on
    targetDb: float  # The average it was asked to land on
    elapsedSec: float  # How much was played, whole seconds
    totalSec: float  # How much the whole would play, in seconds
    volumeBefore: float  # The level it was measured at, which the track still has
    answer: LevelAnswer  # What it came to; never none, since a measurement that heard nothing fails with noSignal


class LevelMatchDone(TypedDict):
    """
    Applied: the track's level was moved. The new level is in tracks, in the
    same patch. revertLevelMatch puts the old one back.
    """
    phase: Literal["done"]
    track: str  # Track id
    meter: LevelMeter  # The meter it was read on
    targetDb: float  # The average it was asked to land on
    elapsedSec: float  # How much was played, whole seconds
    totalSec: float  # How much the whole would play, in seconds
    averageDb: float  # The average the meter read at the old level, one decimal
    volumeBefore: float  # The level it was measured at
    volumeAfter: float  # The level it now has


class LevelMatchFailed(TypedDict):
    """
    Ended without an answer. Nothing was changed, and the deck and the desk
    were put back.
    """
    phase: Literal["failed"]
    track: str  # Track id
    meter: LevelMeter  # The meter it was to be read on
    targetDb: float  # The average it was asked to land on
    elapsedSec: float  # How much had been played, whole seconds
    totalSec: float  # How much the whole would have played, in seconds
    volumeBefore: float  # The level it was being measured at, which the track still has
    why: LevelFailure


"""
What the server's one level measurement is doing, or what the last one came
to. A measurement plays a track to the desk from its start and reads the meter
it was given; what that average says the track's level should be is applied
only when a person applies it. It takes minutes, so it is state: every screen
can say the deck is in use and why. What one came to stays until the next
starts or it is set aside; a restart forgets it.
"""
LevelMatch = LevelMatchIdle | LevelMatchMeasuring | LevelMatchPaused | LevelMatchMeasured | LevelMatchDone | LevelMatchFailed


class FetchProgressStarting(TypedDict):
    """Nothing has arrived yet: the video is being looked up"""
    stage: Literal["starting"]


class FetchProgressDownloading(TypedDict):
    """The audio is arriving"""
    stage: Literal["downloading"]
    percent: float  # How much has arrived, 0-100, whole numbers


class FetchProgressConverting(TypedDict):
    """All of it has arrived and is being made into an mp3"""
    stage: Literal["converting"]


"""
How far a fetch has got. A stage rather than a bare percentage, because the
last stage has none to give: the audio has all arrived and is being made into
an mp3, and the converter says nothing about how far along it is. Sent at most
once a second.
"""
FetchProgress = FetchProgressStarting | FetchProgressDownloading | FetchProgressConverting


class FlowPartMusic(TypedDict):
    """
    Play these tracks in order so the last one finishes at endsAt. Started
    late, the server joins the timeline part-way through. The whole span must
    fall inside the flow's lock window.
    """
    kind: Literal["music"]
    tracks: list[ScheduledTrack]  # The tracks in play order, each with the level it plays at
    endsAt: str  # Instant the last track must finish


class FlowPartCountdown(TypedDict):
    """
    Count down to a moment, on the band's ears alone: the count (카운트다운을 시작합니다,
    then 10 to 1) always, ending exactly at at, and ahead of it whichever
    notices were ticked, each on its own second. The server picks the audio by
    role from its tracks and plays each at that track's own level. It is one
    block, from 10 seconds before its first sound to zero: nothing else sounds
    in it, and the desk is set so the music player reaches AuxMix alone —
    which the band hears on their P16s — and put back after. The block must
    lie inside the lock window (countdownOutsideLock) and clear of the flow's
    music (countdownOverlapsMusic), and no notice may start before the one
    ahead of it has ended (noticesOverlap); a countdown track missing from the
    library is noticeMissing. A flow is never started inside its countdown's
    block (countdownUnderway): started before it, the countdown plays whole;
    after it, the countdown is behind it.
    """
    kind: Literal["countdown"]
    at: str  # Instant the count reaches zero
    notices: list[float]  # The notices ahead of the count, each as the beforeSec of a notice track, so it starts that many seconds before zero. Empty for the count alone; each number at most once.


"""
One thing a flow does on top of holding the gate. The lock is not among these:
every flow holds it, so it is a field of the flow rather than a part that
could be left out. A new capability later is a new kind here rather than a new
command.
"""
FlowPart = FlowPartMusic | FlowPartCountdown


class DeckSourceSong(TypedDict):
    """The panel's deck. Which song is in the song attribute."""
    source: Literal["song"]


class DeckSourceTrack(TypedDict):
    """A library track, which only an admin holding the gate can put on"""
    source: Literal["track"]
    id: str  # Track id from the tracks attribute


"""
What has the deck. The panel's own two-song deck is the ordinary case; a
library track is something an admin put on while the gate was held, and it
comes off again when the gate opens.
"""
DeckSource = DeckSourceSong | DeckSourceTrack


class ConsoleReadUnknown(TypedDict):
    """No answer from the console yet, or the last one has gone stale"""
    kind: Literal["unknown"]


class ConsoleReadRead(TypedDict):
    """The desk's own answer"""
    kind: Literal["read"]
    on: bool
    db: float  # The input's level in decibels, which is what the desk itself shows. The console speaks a 0..1 fader position instead; the curve between the two — four straight segments, steeper at the bottom — is applied here so it lives in one place rather than in every client that wants to show a level.


"""
One console input as last heard from the desk. The console answers over UDP
with no session, so silence is a real state: unknown says nobody has heard,
not that the input is off.
"""
ConsoleRead = ConsoleReadUnknown | ConsoleReadRead


class FlowStatusIdle(TypedDict):
    """No flow is running"""
    phase: Literal["idle"]


class FlowStatusWaiting(TypedDict):
    """A flow is accepted but none of its parts has started yet"""
    phase: Literal["waiting"]
    id: str  # The id the caller gave this flow, handed back so it can tell which of its flows is running. A name cannot: two may share one.
    name: str
    startsAt: str  # Instant its first part begins


class FlowStatusPlaying(TypedDict):
    """The flow's music is sounding"""
    phase: Literal["playing"]
    id: str  # The id the caller gave this flow, handed back so it can tell which of its flows is running. A name cannot: two may share one.
    name: str
    track: FlowTrack
    endsAt: str  # Instant the music finishes


class FlowStatusHolding(TypedDict):
    """Nothing is sounding, but the flow still holds the admin lock"""
    phase: Literal["holding"]
    id: str  # The id the caller gave this flow, handed back so it can tell which of its flows is running. A name cannot: two may share one.
    name: str
    unlockAt: str  # Instant the lock releases
    deckHeld: bool  # True while the run keeps the deck between its own sounds: from its first sound to its last, the quiet between its music and its countdown and between notices included. The deck is refused with flowActive meanwhile, so a client shows its controls closed. False while the run only holds the gate.


"""
What the server's one flow slot is doing. Each phase carries only the fields
that mean something in it, so a status cannot describe a state the server is
not in. A flow lives only for the length of its run — the schedule it came
from stays with the client that submitted it.
"""
FlowStatus = FlowStatusIdle | FlowStatusWaiting | FlowStatusPlaying | FlowStatusHolding


class State(TypedDict):
    """Attribute values, all present."""
    playback: PlaybackState  # Whether the deck is playing. Writing it fades in or out and holds the audio lock for the length of the fade. A panel song left paused for hours plays from its beginning again. A panel song left playing at volume 0 for a long while is paused by the server, and its volume put back to the song's own level — the one time the server moves the volume on its own. Refused with flowActive while a flow holds the deck (its status playing, or holding with deckHeld): the run was handed the deck and puts it back itself. A flow that only holds the gate is keeping the panel out, not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck.
    volume: float  # Output volume, 0-100, whole numbers — a value with a fraction is rounded rather than refused, since a dragged fader sends the ratio of a pixel to a width. Reports what is *sounding*: while a run plays, this is the level that run was written with, not the one the panel was left at, and the panel's own level comes back with its song. Applies immediately, so it is safe to write continuously while dragging a fader. Refused with flowActive while a flow holds the deck (its status playing, or holding with deckHeld): the run was handed the deck and puts it back itself. A flow that only holds the gate is keeping the panel out, not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck.
    mute: MuteState  # Whether output is muted. Refused with flowActive while a flow holds the deck (its status playing, or holding with deckHeld): the run was handed the deck and puts it back itself. A flow that only holds the gate is keeping the panel out, not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck.
    loop: bool  # Whether what is on the deck repeats. Always true unless the gate is held: the panel's two songs are meant to run under a service without ending, and nobody at the panel should be able to stop that. Writable only while the gate is held, and refused with flowActive while a run holds the deck (its status playing, or holding with deckHeld) — it describes what is on the deck, and a run's track made to repeat is a timeline that never finishes. A run merely holding the gate is not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck. Reset to true when the gate opens — like everything else the gate changes, it goes back to the user's state.
    tracks: list[Track]  # Every track the server can play, each with the level it sounds at, in the order to show them. State rather than part of ready, because tracks are added, renamed and deleted while clients are connected. Read-only — addTrack, setTrackVolume, renameTrack and deleteTrack move it.
    trackFetch: TrackFetch  # Whether a track is being fetched from YouTube right now. Changes in the same patch as the tracks it produced, so a screen never sees the fetch end before the track appears. Read-only — addTrack moves it.
    levelMatch: LevelMatch  # What the level measurement is doing, or what the last one came to. Changes in the same patch as the tracks it moved, so a screen never sees it done before the new level. Read-only — the level commands (matchTrackLevel, stopLevelMatch, resumeLevelMatch, applyLevelMatch, cancelLevelMatch, revertLevelMatch) move it.
    deck: DeckSource  # What is on the deck: the panel's own song, a library track an admin put on, or a run's own track — its music or a countdown notice, told as each one starts, and the song again when the run gives the deck back. Read-only — song and playTrack are what move it, besides a run.
    unlockWhenDone: bool  # Whether the music stopping also releases the gate, restoring the user's song on the way out. For putting one piece on and walking away. 'Stopping' means either the track running out or musicEndsAt arriving — with loop on, only the latter can ever happen. Writable only while a *person* is holding the gate — during a run the gate is the run's and there is no hold to arm, so this is refused with flowActive. False again once the gate opens.
    musicEndsAt: MusicEnd  # When the music an admin put on should stop. This is what makes a repeating track finite: looping audio has no end of its own, so without it a gate held over that music is held until somebody comes back. A client should ask the moment loop is switched on, and while the answer is undecided say plainly — in words, not as an alarm — that nothing will stop by itself. Reaching an instant stops the music and puts the user's song back; the gate goes too if unlockWhenDone is on. Writable only while a *person* is holding the gate, for the same reason unlockWhenDone is; refused with flowActive during a run. Undecided again once the gate opens.
    song: str  # Id of the selected song, one of the ids listed in ready.songs. Writing it switches to that song at its beginning, paused, at the song's own level: no song keeps its place across a change. Refused with deckPlaying while the deck is playing, so a tap never switches the music under the room — pause first; writing the song already on the deck changes nothing and is not refused. It is an id rather than a fixed set because which songs exist, and what they are called, is the server's to say. Refused with flowActive while a flow holds the deck (its status playing, or holding with deckHeld): the run was handed the deck and puts it back itself. A flow that only holds the gate is keeping the panel out, not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck.
    adminLock: bool  # Global gate on non-admin writes. Any admin may release it, it survives disconnects, and it is cleared by a restart. A gate a person engaged also lapses by itself — see adminHold. A run engages the same gate, and a run starting over a person's hold takes it: a scheduled service outranks an ad-hoc lock, and the hold stops counting from that moment rather than expiring later under music that is playing. A run ending while a person has a track only an admin can put on the deck does not release it: it stays, as that person's hold. Releasing it, or a run taking it, ends a level measurement, which puts the deck and the desk back on its way out.
    adminHold: Deadline  # When a gate a person engaged lapses by itself. It waits for music that has an end — a track that will finish, or one told when to stop — because releasing under a song that is still sounding opens the panel mid-music. Never more than an hour ahead: a panel locked and forgotten is a panel nobody in the building can use, and the person who locked it has usually gone home. Repeating music nobody gave an end to is not cut either: at the lapse its repeat is turned off, it plays out the pass it is in, and the gate opens once it has ended. Lapsing does what releasing does — the user's song comes back with it. A gate a run left as a person's hold counts its hour from the run's end. extendAdminHold pushes it out while somebody is still there. Reads none when the gate is open, and while a flow holds it: a run names its own window and ends on its own.
    audioLock: bool  # True while the audio device is mid-transition: a fade in or out, a song or track being put on, or a volume move from its start until it lands. Read-only, and it refuses everyone including admins: it guards the device, not permissions.
    isAdmin: bool  # Whether this connection holds admin rights. Per-connection, so it is only ever sent to the client it describes.
    flow: FlowStatus  # What the server's one flow slot is doing. Always readable: an idle slot says so rather than reading as nothing. Read-only — startFlow and stopFlow change it.
    schedule: list[ScheduleEntry]  # The weekly calendar this server keeps: every flow that may be run, in the order they were written. State rather than a one-shot list, because it is edited while clients are connected. Read-only — saveFlow and deleteFlow move it. It lives here because it is persistent, and because whether a track may be deleted depends on whether a flow still names it, which only whoever holds both can answer.
    clockOffsetSec: float  # How far ahead of standard time the church clock runs, in seconds, kept to the millisecond — a correction set by pressing a key on the wall clock's flip is rarely a whole second. Negative means behind. Every instant on this wire is read against it, so writing it moves the whole schedule. Refused with adminLocked while the gate is held: a flow holds the gate for its whole run, which makes it impossible to move the clock out from under music that is already playing. Survives restarts.
    console: list[ConsoleInput]  # The inputs this server drives, in the order to show them, each with what the mixing desk itself reports for it. Read-only: enableConsoleInput changes the desk, and the desk's next answer changes this. Each starts unknown and falls back to unknown when the desk stops answering, so a dead console never wears a live face. Every input unknown means the desk is not answering — switched off or out of reach — and enableConsoleInput and initializeConsole are refused with consoleSilent then.
    deskUse: DeskUse  # What the server holds on the X32 for itself (a countdown, a level measurement, or putting back what one left after a restart), what anyone moved there meanwhile, and the notes it keeps of moves it put back. Read-only: the countdown and the level measurement set it, and dismissDeskNote sets a note aside.
    fadeInMs: float  # How long a fade in takes, in milliseconds: the deck's play, and a run joining a track part-way. Set by an admin within its range and kept across restarts; a fade already under way keeps the length it began with.
    fadeOutMs: float  # How long a fade out takes, in milliseconds: the deck's pause, and the deck taken from a song that is playing. Set by an admin within its range and kept across restarts.
    devices: list[KnownDevice]  # Every device that has ever connected, one per key or, for a device without one, per name; most recently seen first, at most 100 — whether it is connected now, where from, when it was first and last seen, and whether it was granted admin. Kept across restarts. Read-only: devices are added by connecting and taken off by forgetDevice, and grantDeviceAdmin and revokeDeviceAdmin set admin.
    chat: OwnChat  # What this connection's device and the broadcast room have written to each other. Per-connection, so it is only ever sent to the device whose chat it is. Messages are kept 30 days, across restarts, the last 300 of each device. Read-only: sendChat adds to it, confirmOwnChat marks what was read.
    roomChat: RoomChat  # Every device's chat, for the broadcast room. Per-connection: an admin's connection gets every thread, on every change; any other gets notAdmin. Read-only: sendChatTo, confirmChat and dismissChat change it.
    appVersions: AppVersions  # Which version of the panel app the server has to give, for each device it is made for: what GET /apk/phone and GET /apk/tablet hand out. Read out of the APKs themselves and looked at again every few minutes, so a new release needs nothing but its APK. Read-only.
    contact: ContactOnDuty  # Who to call right now, told again whenever it changes: a service's contact in their hours, the lead outside them, or whoever an admin chose. A client keeps the last one, since the screen that needs it most is the one shown when the server cannot be reached. Read-only: chooseContact changes it.
    contacts: ContactSetup  # Everyone who may be on duty and their hours, written whole. Kept across restarts. Refused with invalidValue for a lead without a name and a number, two services by one id or role, or hours in which two would be on duty at once.
    countdownBuses: list[CountdownBus]  # Every X32 bus a countdown may be heard on, in the desk's order, and which it goes to: the count and its notices sound on those buses and nowhere else. Kept across restarts. Read-only: setCountdownBuses changes it.
    volumePresets: list[VolumeMove]  # Volume moves an admin keeps at hand, in the order to show them, at most 6 — each run with moveVolume. Kept across restarts.


class StatePatch(TypedDict, total=False):
    """Attributes that changed. Absent means unchanged."""
    playback: PlaybackState  # Whether the deck is playing. Writing it fades in or out and holds the audio lock for the length of the fade. A panel song left paused for hours plays from its beginning again. A panel song left playing at volume 0 for a long while is paused by the server, and its volume put back to the song's own level — the one time the server moves the volume on its own. Refused with flowActive while a flow holds the deck (its status playing, or holding with deckHeld): the run was handed the deck and puts it back itself. A flow that only holds the gate is keeping the panel out, not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck.
    volume: float  # Output volume, 0-100, whole numbers — a value with a fraction is rounded rather than refused, since a dragged fader sends the ratio of a pixel to a width. Reports what is *sounding*: while a run plays, this is the level that run was written with, not the one the panel was left at, and the panel's own level comes back with its song. Applies immediately, so it is safe to write continuously while dragging a fader. Refused with flowActive while a flow holds the deck (its status playing, or holding with deckHeld): the run was handed the deck and puts it back itself. A flow that only holds the gate is keeping the panel out, not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck.
    mute: MuteState  # Whether output is muted. Refused with flowActive while a flow holds the deck (its status playing, or holding with deckHeld): the run was handed the deck and puts it back itself. A flow that only holds the gate is keeping the panel out, not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck.
    loop: bool  # Whether what is on the deck repeats. Always true unless the gate is held: the panel's two songs are meant to run under a service without ending, and nobody at the panel should be able to stop that. Writable only while the gate is held, and refused with flowActive while a run holds the deck (its status playing, or holding with deckHeld) — it describes what is on the deck, and a run's track made to repeat is a timeline that never finishes. A run merely holding the gate is not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck. Reset to true when the gate opens — like everything else the gate changes, it goes back to the user's state.
    tracks: list[Track]  # Every track the server can play, each with the level it sounds at, in the order to show them. State rather than part of ready, because tracks are added, renamed and deleted while clients are connected. Read-only — addTrack, setTrackVolume, renameTrack and deleteTrack move it.
    trackFetch: TrackFetch  # Whether a track is being fetched from YouTube right now. Changes in the same patch as the tracks it produced, so a screen never sees the fetch end before the track appears. Read-only — addTrack moves it.
    levelMatch: LevelMatch  # What the level measurement is doing, or what the last one came to. Changes in the same patch as the tracks it moved, so a screen never sees it done before the new level. Read-only — the level commands (matchTrackLevel, stopLevelMatch, resumeLevelMatch, applyLevelMatch, cancelLevelMatch, revertLevelMatch) move it.
    deck: DeckSource  # What is on the deck: the panel's own song, a library track an admin put on, or a run's own track — its music or a countdown notice, told as each one starts, and the song again when the run gives the deck back. Read-only — song and playTrack are what move it, besides a run.
    unlockWhenDone: bool  # Whether the music stopping also releases the gate, restoring the user's song on the way out. For putting one piece on and walking away. 'Stopping' means either the track running out or musicEndsAt arriving — with loop on, only the latter can ever happen. Writable only while a *person* is holding the gate — during a run the gate is the run's and there is no hold to arm, so this is refused with flowActive. False again once the gate opens.
    musicEndsAt: MusicEnd  # When the music an admin put on should stop. This is what makes a repeating track finite: looping audio has no end of its own, so without it a gate held over that music is held until somebody comes back. A client should ask the moment loop is switched on, and while the answer is undecided say plainly — in words, not as an alarm — that nothing will stop by itself. Reaching an instant stops the music and puts the user's song back; the gate goes too if unlockWhenDone is on. Writable only while a *person* is holding the gate, for the same reason unlockWhenDone is; refused with flowActive during a run. Undecided again once the gate opens.
    song: str  # Id of the selected song, one of the ids listed in ready.songs. Writing it switches to that song at its beginning, paused, at the song's own level: no song keeps its place across a change. Refused with deckPlaying while the deck is playing, so a tap never switches the music under the room — pause first; writing the song already on the deck changes nothing and is not refused. It is an id rather than a fixed set because which songs exist, and what they are called, is the server's to say. Refused with flowActive while a flow holds the deck (its status playing, or holding with deckHeld): the run was handed the deck and puts it back itself. A flow that only holds the gate is keeping the panel out, not using the deck, so this stays writable then. Refused with levelMatching while a level measurement has the deck.
    adminLock: bool  # Global gate on non-admin writes. Any admin may release it, it survives disconnects, and it is cleared by a restart. A gate a person engaged also lapses by itself — see adminHold. A run engages the same gate, and a run starting over a person's hold takes it: a scheduled service outranks an ad-hoc lock, and the hold stops counting from that moment rather than expiring later under music that is playing. A run ending while a person has a track only an admin can put on the deck does not release it: it stays, as that person's hold. Releasing it, or a run taking it, ends a level measurement, which puts the deck and the desk back on its way out.
    adminHold: Deadline  # When a gate a person engaged lapses by itself. It waits for music that has an end — a track that will finish, or one told when to stop — because releasing under a song that is still sounding opens the panel mid-music. Never more than an hour ahead: a panel locked and forgotten is a panel nobody in the building can use, and the person who locked it has usually gone home. Repeating music nobody gave an end to is not cut either: at the lapse its repeat is turned off, it plays out the pass it is in, and the gate opens once it has ended. Lapsing does what releasing does — the user's song comes back with it. A gate a run left as a person's hold counts its hour from the run's end. extendAdminHold pushes it out while somebody is still there. Reads none when the gate is open, and while a flow holds it: a run names its own window and ends on its own.
    audioLock: bool  # True while the audio device is mid-transition: a fade in or out, a song or track being put on, or a volume move from its start until it lands. Read-only, and it refuses everyone including admins: it guards the device, not permissions.
    isAdmin: bool  # Whether this connection holds admin rights. Per-connection, so it is only ever sent to the client it describes.
    flow: FlowStatus  # What the server's one flow slot is doing. Always readable: an idle slot says so rather than reading as nothing. Read-only — startFlow and stopFlow change it.
    schedule: list[ScheduleEntry]  # The weekly calendar this server keeps: every flow that may be run, in the order they were written. State rather than a one-shot list, because it is edited while clients are connected. Read-only — saveFlow and deleteFlow move it. It lives here because it is persistent, and because whether a track may be deleted depends on whether a flow still names it, which only whoever holds both can answer.
    clockOffsetSec: float  # How far ahead of standard time the church clock runs, in seconds, kept to the millisecond — a correction set by pressing a key on the wall clock's flip is rarely a whole second. Negative means behind. Every instant on this wire is read against it, so writing it moves the whole schedule. Refused with adminLocked while the gate is held: a flow holds the gate for its whole run, which makes it impossible to move the clock out from under music that is already playing. Survives restarts.
    console: list[ConsoleInput]  # The inputs this server drives, in the order to show them, each with what the mixing desk itself reports for it. Read-only: enableConsoleInput changes the desk, and the desk's next answer changes this. Each starts unknown and falls back to unknown when the desk stops answering, so a dead console never wears a live face. Every input unknown means the desk is not answering — switched off or out of reach — and enableConsoleInput and initializeConsole are refused with consoleSilent then.
    deskUse: DeskUse  # What the server holds on the X32 for itself (a countdown, a level measurement, or putting back what one left after a restart), what anyone moved there meanwhile, and the notes it keeps of moves it put back. Read-only: the countdown and the level measurement set it, and dismissDeskNote sets a note aside.
    fadeInMs: float  # How long a fade in takes, in milliseconds: the deck's play, and a run joining a track part-way. Set by an admin within its range and kept across restarts; a fade already under way keeps the length it began with.
    fadeOutMs: float  # How long a fade out takes, in milliseconds: the deck's pause, and the deck taken from a song that is playing. Set by an admin within its range and kept across restarts.
    devices: list[KnownDevice]  # Every device that has ever connected, one per key or, for a device without one, per name; most recently seen first, at most 100 — whether it is connected now, where from, when it was first and last seen, and whether it was granted admin. Kept across restarts. Read-only: devices are added by connecting and taken off by forgetDevice, and grantDeviceAdmin and revokeDeviceAdmin set admin.
    chat: OwnChat  # What this connection's device and the broadcast room have written to each other. Per-connection, so it is only ever sent to the device whose chat it is. Messages are kept 30 days, across restarts, the last 300 of each device. Read-only: sendChat adds to it, confirmOwnChat marks what was read.
    roomChat: RoomChat  # Every device's chat, for the broadcast room. Per-connection: an admin's connection gets every thread, on every change; any other gets notAdmin. Read-only: sendChatTo, confirmChat and dismissChat change it.
    appVersions: AppVersions  # Which version of the panel app the server has to give, for each device it is made for: what GET /apk/phone and GET /apk/tablet hand out. Read out of the APKs themselves and looked at again every few minutes, so a new release needs nothing but its APK. Read-only.
    contact: ContactOnDuty  # Who to call right now, told again whenever it changes: a service's contact in their hours, the lead outside them, or whoever an admin chose. A client keeps the last one, since the screen that needs it most is the one shown when the server cannot be reached. Read-only: chooseContact changes it.
    contacts: ContactSetup  # Everyone who may be on duty and their hours, written whole. Kept across restarts. Refused with invalidValue for a lead without a name and a number, two services by one id or role, or hours in which two would be on duty at once.
    countdownBuses: list[CountdownBus]  # Every X32 bus a countdown may be heard on, in the desk's order, and which it goes to: the count and its notices sound on those buses and nowhere else. Kept across restarts. Read-only: setCountdownBuses changes it.
    volumePresets: list[VolumeMove]  # Volume moves an admin keeps at hand, in the order to show them, at most 6 — each run with moveVolume. Kept across restarts.


class WriteRequest(TypedDict):
    """One write targets one attribute. See ATTRIBUTES for the value type."""
    field: str
    value: object


class AuthenticateArgs(TypedDict):
    """
    Claim admin rights for this connection. Success shows up as isAdmin in a
    state patch; failure comes back as rejected with invalidPassword.
    """
    password: str


class EnableConsoleInputArgs(TypedDict):
    """
    Switch a mixing console input on, its faders put back to nominalDb —
    except an adjustable input, which comes back on at the level a person left
    it. Not subject to the audio lock, and open to anyone the admin lock is
    not holding back — the console keeps no protected state. It reports
    nothing back, so there is no attribute to read. Refused with consoleHeld
    while the server has set part of the desk aside and this input is in it:
    the server puts it back itself when it is done, and the input can be
    switched on again then. Refused with consoleSilent, before anything is
    sent, while the desk is not answering — every input in the console
    attribute reads unknown, the same test a screen shows it by. Nothing is
    kept for later: a desk switched on again is not changed by a press it
    missed.
    """
    input: str  # An id from the console attribute


class InitializeConsoleArgs(TypedDict):
    """
    Put the mixing desk into the state a service starts from: every input a
    service starts with on, an input a person sets the level of (외부입력)
    switched off and its faders at -90, the desk's -∞, the mute group
    released, and the masters at their levels. The steps are ordered and paced
    by the server, because raising the main before the matrix has come down
    would let the room hear everything at once. Like enableConsoleInput it
    takes no audio lock and reports nothing back — the desk's own answers
    arrive through the console attribute. Takes a few hundred milliseconds to
    finish, so a client should not expect the reading to have changed by the
    time the call returns. Refused with consoleHeld, before anything is sent,
    while the server has set aside any part of the desk it would write, and
    then with consoleSilent while the desk is not answering (every input reads
    unknown), as enableConsoleInput is. Nothing is kept for later: a desk
    switched on again is not changed by a press it missed.
    """
    pass


class SetConsoleInputLevelArgs(TypedDict):
    """
    Move an adjustable input's fader to a level, every channel it drives
    keeping its own distance from the first. Gated like enableConsoleInput: no
    audio lock, open to anyone the admin lock is not holding back, refused
    with consoleHeld and then consoleSilent before anything is sent. It does
    not switch the input on — a muted input moved is still muted. Nothing
    answers; the desk's next reading arrives through the console attribute
    within a second. A drag may send one every 100 ms; each is sent as it
    comes.
    """
    input: str  # An id from the console attribute whose adjustable is true; any other is invalidValue
    db: float  # The level in decibels, -90 (the desk's -∞) to 10, as the desk shows it; outside that is invalidValue


class StartFlowArgs(TypedDict):
    """
    Hand the server one run, spelled out in instants, and it owns that run to
    the end: it keeps to the wall clock, restores the user's song afterwards,
    and cleans up however it finishes. This is the primitive underneath
    startScheduledFlow, which is how a calendar entry is normally run — reach
    for this one only to run something that is not on the calendar. Every flow
    holds the admin gate for a window it names, and music must finish inside
    that window: running past the unlock is refused with musicOutsideLock
    rather than played on an open panel, as is music that would end before the
    gate even engages, since it could never sound. A timeline that begins
    before the window is accepted — the sound starts with the lock and joins
    the timeline where it already is, the opening cut exactly like a late
    start. Only one flow runs at a time. A flow whose window has already
    closed is refused with windowPassed rather than accepted and completed
    instantly, so pressing start never looks like nothing happened. A
    countdown part is refused as its kind describes — countdownOutsideLock,
    countdownOverlapsMusic, noticesOverlap, noticeMissing — and the whole flow
    with countdownUnderway when pressed inside the countdown's block; a music
    part naming a countdown track is refused with noticeTrack.
    """
    id: str  # The caller's own id for this flow, uninterpreted and handed back on every status.
    name: str  # Display name, e.g. '수요 예배'
    lock: FlowLock  # The window this run holds the admin gate for
    parts: list[FlowPart]  # What this run does besides holding the gate. Empty for a lock-only flow; at most one of each kind.


class StopFlowArgs(TypedDict):
    """
    End the running flow now. A deck the run still holds goes back to the one
    it was handed and the admin lock is released. A deck a person has used
    since the run gave it back, or before it ever took it, is left exactly as
    it is: one of the panel's songs opens the gate over it, while a track only
    an admin can put on keeps the gate, as that person's hold — the same as a
    run ending on its own.
    """
    pass


class ExtendAdminHoldArgs(TypedDict):
    """
    Pushes back when the gate lapses, by thirty minutes, never past an hour
    from now. So it can be pressed as often as somebody is there to press it,
    and the moment nobody is, the hour starts running out. Refused with
    adminUnlocked when no gate is held, and with flowActive while a flow holds
    one — a run's window is the run's.
    """
    pass


class SaveFlowArgs(TypedDict):
    """
    Create or replace one calendar entry, and write the calendar to disk.
    Validated the way the file is at boot, so an entry saved here cannot be
    one the next boot refuses. Refused with musicOutsideLock if the music
    could not finish inside the gate window, and with unknownTrack if it names
    a track this server does not have — both caught while somebody is still
    editing rather than at 19:30 on a Wednesday. Its countdown is checked the
    way a start would check it, against today: countdownOutsideLock,
    countdownOverlapsMusic, noticesOverlap and noticeMissing; music naming a
    countdown track is noticeTrack.
    """
    flow: ScheduleEntry  # The entry to write. A known id replaces in place; a new one is appended.


class DeleteFlowArgs(TypedDict):
    """
    Remove one calendar entry. A run already in flight is untouched — it
    stopped being this entry the moment it started.
    """
    id: str  # Entry id from the schedule attribute


class StartScheduledFlowArgs(TypedDict):
    """
    Run a calendar entry now. The server turns its wall-clock times into
    instants against church time and the day it is being started on, then runs
    it exactly as startFlow would. Refused with windowPassed if today is not
    one of its weekdays.
    """
    id: str  # Entry id from the schedule attribute


class SkipFlowArgs(TypedDict):
    """
    Pass over today's occurrence of an auto-start entry. Next week stands.
    Forgotten at the end of the day and on restart — a skip is about one
    service, not a setting.
    """
    id: str  # Entry id from the schedule attribute


class SetTrackVolumeArgs(TypedDict):
    """
    Set the level a track sounds at, kept across restarts. Applies from the
    next time the track is chosen — it does not move a level that is already
    playing, which is what the volume attribute is for.
    """
    id: str  # Track id from the tracks attribute
    volume: float  # 0-100


class AddTrackArgs(TypedDict):
    """
    Make a new track, stored on the server for good: its audio moves into the
    library's folder and the track is written to the manifest, so it survives
    a restart. It arrives on every client as a tracks patch, at the level
    every new track starts at (50), and the panel does not offer it — a
    library track needs the gate. Surrounding spaces are trimmed from the
    title, and a title left empty is refused with invalidValue before the
    audio is touched, so the same upload can be tried again with a name.
    Titles are unique: one another track already has, or that a fetch in
    flight is about to take, is refused with titleTaken — also before the
    audio is touched. Refused with unknownUpload for an upload that was never
    made, has already become a track, or was not claimed in time. From YouTube
    the server fetches the audio itself, one video at a time: trackFetch says
    so to every client while it runs, and the command answers when it ends.
    Refused with invalidValue for an address that is not YouTube's, fetchBusy
    while another fetch runs, tooLarge past 300MB, and fetchFailed for a video
    that cannot be had — gone, private, blocked, or not done within ten
    minutes.
    """
    title: str  # What to call it. Always given — never taken from the file.
    source: TrackSource  # Where the audio comes from


class RenameTrackArgs(TypedDict):
    """
    Change what a track is called. Its id and audio stay as they are, so every
    flow that names it still does. Surrounding spaces are trimmed, and a title
    left empty is refused with invalidValue, one another track already has
    with titleTaken. Refused with deckSong for a song the panel offers: those
    are named once, in ready.songs, and a panel installed by hand is not asked
    to notice a rename. Refused with noticeTrack for a countdown track.
    """
    id: str  # Track id from the tracks attribute
    title: str  # The new name


class DeleteTrackArgs(TypedDict):
    """
    Take a track out of the library and delete its audio file. Refused with
    deckSong for a song the panel offers, and with trackInUse while anything
    still needs it: a calendar entry that names it, the run in flight, or the
    deck it is on right now. A run copies its tracks when it starts, so the
    calendar alone would let a run lose a track it has yet to play. Refused
    with noticeTrack for a countdown track: a countdown needs it.
    """
    id: str  # Track id from the tracks attribute


class SelectTrackArgs(TypedDict):
    """
    Put a library track on the deck, paused at its start, at its own level —
    the same act as writing the song attribute, for the tracks that are not
    among ready.songs. Playing it is a separate write to playback. Refused
    with adminUnlocked unless the gate is held: while the panel is open it
    shows the song it thinks is playing, and a track it never chose would make
    that a lie. Refused with flowActive while a run holds the deck (its status
    playing, or holding with deckHeld) — a run holds the gate, so that first
    check passes during a service and this one is what keeps the deck the
    run's. While a run only holds the gate this is allowed, and what it puts
    on is faded out when the run's own music comes due; the run goes back to
    the deck it was handed, not to the track somebody put on during its quiet
    half. Releasing the gate takes the track off and puts the user's song
    back. Refused with levelMatching while a level measurement has the deck,
    with deckPlaying while the deck is playing (pause first, as with a song),
    and with noticeTrack for a countdown track — only a flow's countdown plays
    those.
    """
    id: str  # Track id from the tracks attribute


class MatchTrackLevelArgs(TypedDict):
    """
    Measure a track on the desk: what level would make the chosen meter
    average the target. Everything about it — the track, the meter, whether
    the main is muted, the target and the span — is decided here, before it
    starts. Whatever the meter asks of the desk is set and read back before
    anything plays; the track then plays from its start at its own level while
    the meter is read, and the deck and the desk are put back after it has
    stopped — however it ends. The average leaves out silence and the passages
    well under the song's own level, so a quiet verse does not drag it down.
    Nothing is changed by measuring: levelMatch reads measured with the
    answer, and applyLevelMatch writes it down for the track as setTrackVolume
    would; a flow already saved keeps the levels it was written with. Answers
    as soon as it is accepted; how it goes is in levelMatch, and it replaces
    whatever the last measurement came to. Only for a person holding the gate
    with nothing playing: refused with adminUnlocked when the gate is open,
    flowActive when the gate is a run's, deckPlaying while the deck plays,
    deviceBusy while it is mid-transition (a paused deck's volume move),
    deckMuted while output is muted (it would measure silence), levelMatching
    while another measurement runs or is paused, unknownTrack, and
    invalidValue for a target outside -60 to 0, a span or a meter that is not
    one. While it runs or is paused the deck is the measurement's — song,
    playback, volume, mute, loop and selectTrack are refused with
    levelMatching — and what it holds on the desk cannot be switched from here
    (consoleHeld). Releasing the gate, a run taking it, or a hand moving what
    it holds at the desk ends it. A level change applies from the next time
    the track is chosen.
    """
    track: str  # Track id from the tracks attribute
    meter: LevelMeter  # Which meter to read, and for the main whether to mute it
    targetDb: float  # The average the meter should read for this track, in dB under full scale, -60 to 0. Always given: there is no level the server would assume.
    span: LevelSpan  # How much of the track to play


class StopLevelMatchArgs(TypedDict):
    """
    Stop the running measurement where it is: the track stops at once, without
    a fade, the deck and the desk stay as the measurement set them, and
    levelMatch reads paused with what the part played so far comes to. Refused
    with notMeasuring unless one is running.
    """
    pass


class ResumeLevelMatchArgs(TypedDict):
    """
    Go on with a paused measurement from where it stopped, its average carried
    on. Refused with notMeasuring unless one is paused.
    """
    pass


class ApplyLevelMatchArgs(TypedDict):
    """
    Write down the level the measurement came to for its track, as
    setTrackVolume would. A paused one is ended first: the track stops for
    good and the deck and the desk are put back before the level is written.
    levelMatch reads done, in the same patch as tracks. Refused with
    notMeasuring unless one is paused or measured, outOfReach when its answer
    is, invalidValue when it has none yet, and unknownTrack when the track has
    gone.
    """
    pass


class CancelLevelMatchArgs(TypedDict):
    """
    Set a paused or measured measurement aside with nothing changed: a paused
    one's track stops for good and the deck and the desk are put back.
    levelMatch reads idle. Refused with notMeasuring unless one is paused or
    measured.
    """
    pass


class RevertLevelMatchArgs(TypedDict):
    """
    Put back the level an applied measurement replaced. levelMatch reads
    measured again, so it can be applied once more. Refused with notMeasuring
    unless the last one was applied, and unknownTrack when the track has gone.
    """
    pass


class ChooseContactArgs(TypedDict):
    """
    Put somebody on duty by hand, until the hours next change. Choosing
    whoever the hours give now puts the hours back in charge. Refused with
    invalidValue for an id contacts does not have, or one whose person is
    unset.
    """
    id: str  # lead, or a service contact's id


class SetCountdownBusesArgs(TypedDict):
    """
    Choose the X32 buses a countdown is heard on, replacing the ones chosen
    before. It changes nothing on the desk by itself: the desk is set as a
    countdown's block opens and put back when the count ends. A run already
    going takes the change too, unless its countdown's block has opened.
    Refused with invalidValue for an empty list, a bus countdownBuses does not
    offer, or one named twice.
    """
    buses: list[float]  # Bus numbers from the countdownBuses attribute, at least one


class DismissDeskNoteArgs(TypedDict):
    """
    Set one desk note aside once a person has read it. It changes nothing on
    the desk. Refused with invalidValue for a note that is not there.
    """
    id: str  # Note id from the deskUse attribute


class ProveDeviceArgs(TypedDict):
    """
    Prove this connection's device holds the private half of the key it gave
    at hello, by signing ready's challenge. The device is then listed by its
    key, and a device granted admin is admin on this connection from here —
    isAdmin comes true. Refused with invalidValue when no key was given, the
    challenge was already used, or the signature does not verify. A device
    that gave a key and has not proved it — a signature refused, or none
    within 10 seconds of ready — is listed by its name, which can never be
    granted admin.
    """
    signature: str  # ECDSA with SHA-256 over the challenge's 32 bytes, DER, base64 — what Android Keystore's SHA256withECDSA gives


class GrantDeviceAdminArgs(TypedDict):
    """
    Grant a device with a key admin rights: from its next proof on, and at
    once on any connection it has proved, it is admin without the password.
    Kept across restarts. Refused with invalidValue for a device that is not
    listed or has no key.
    """
    id: str  # Device id from the devices attribute


class RevokeDeviceAdminArgs(TypedDict):
    """
    Take a device's granted admin rights away; any connection of it that is
    admin stops being so at once, even one that also gave the password.
    Refused with invalidValue for a device that is not listed.
    """
    id: str  # Device id from the devices attribute


class ForgetDeviceArgs(TypedDict):
    """
    Take a device off the devices list, its granted admin rights with it. A
    device that connects again is listed anew, as on its first connection.
    Refused with deviceConnected while it is connected, and invalidValue for a
    device that is not listed.
    """
    id: str  # Device id from the devices attribute


class SendChatArgs(TypedDict):
    """
    Write to the broadcast room. The message has arrived once chat carries its
    id; the same id sent again changes nothing, so a client that heard nothing
    back sends it again as it was. Taken while the admin lock is held. Refused
    with invalidValue for an id not of 1-64 characters, a text empty or longer
    than 500 characters once trimmed, or a connection whose chat is
    unidentified.
    """
    id: str  # An id the client makes, new for each message, such as a UUID
    text: str


class SendChatToArgs(TypedDict):
    """
    Write to one device from the broadcast room, whether it wrote first or
    not. Everything the device has written counts as confirmed. The same id
    sent again changes nothing. Refused with invalidValue for an id or a text
    sendChat would refuse, or a device not in the devices list or whose
    showsChat is false.
    """
    device: str  # Device id from the devices attribute
    id: str  # An id the client makes, new for each message, such as a UUID
    text: str


class ConfirmOwnChatArgs(TypedDict):
    """
    Tell the broadcast room that this device's person has read its messages,
    up to and including one. Sent by itself while the conversation is open on
    the screen; nobody presses for it. Refused with invalidValue for a message
    that is not in the device's thread or is not the broadcast room's, or a
    connection whose chat is unidentified.
    """
    upTo: str  # Id of the last message read


class ConfirmChatArgs(TypedDict):
    """
    Tell a device that its messages have been read, up to and including one.
    Sent by itself while the conversation is open on the screen; nobody
    presses for it. Naming the last one on the screen keeps a message that
    arrives meanwhile from counting as read. Refused with invalidValue for a
    message that is not in the device's thread or is not the device's own.
    """
    device: str  # Device id from the thread
    upTo: str  # Id of the last message seen


class DismissChatArgs(TypedDict):
    """
    Take a chat off the dashboard, on every screen of the broadcast room. Only
    that: nothing is confirmed, the device is told nothing, and the chat stays
    in roomChat with offDashboard true until the device writes again. Naming
    the last message on the screen keeps one that arrives as it is pressed
    from being missed: the chat then stays on. Refused with invalidValue for a
    message that is not in the device's thread.
    """
    device: str  # Device id from the thread
    upTo: str  # Id of the last message seen, the device's or the broadcast room's


class MoveVolumeArgs(TypedDict):
    """
    Move the volume to a level over a stretch of time, the way a hand slides a
    fader; the volume attribute follows it as it goes, and the level it ends
    at is kept like any volume write. A paused deck is started at 0 and rises
    to the level (playback told as it starts), so '47 over 1s' is one press
    whether the music is on or not; a move to 0 only sets a paused deck's
    level. The device is busy for the whole move, as for a fade: audioLock is
    true from its start until it lands, and meanwhile every write to the deck
    (playback, volume, mute, song), another move, selectTrack and
    matchTrackLevel are refused with deviceBusy; a move to the level already
    playing still holds it for its length. A run taking the deck stops it
    where it is, the level reached kept. Refused with flowActive or
    levelMatching while a run or a measurement has the deck, deviceBusy during
    a fade or another move, and invalidValue for a move outside VolumeMove's
    ranges.
    """
    move: VolumeMove


class InvokeRequest(TypedDict):
    """One invoke runs one command. See the *Args types for its arguments."""
    command: str
    args: dict


ATTRIBUTES: dict[str, dict] = {
    "playback": {"access": "rw", "permission": "any"},
    "volume": {"access": "rw", "permission": "any", "range": (0, 100)},
    "mute": {"access": "rw", "permission": "any"},
    "loop": {"access": "rw", "permission": "admin"},
    "tracks": {"access": "ro"},
    "trackFetch": {"access": "ro"},
    "levelMatch": {"access": "ro"},
    "deck": {"access": "ro"},
    "unlockWhenDone": {"access": "rw", "permission": "admin"},
    "musicEndsAt": {"access": "rw", "permission": "admin"},
    "song": {"access": "rw", "permission": "any"},
    "adminLock": {"access": "rw", "permission": "admin"},
    "adminHold": {"access": "ro"},
    "audioLock": {"access": "ro"},
    "isAdmin": {"access": "ro"},
    "flow": {"access": "ro"},
    "schedule": {"access": "ro"},
    "clockOffsetSec": {"access": "rw", "permission": "admin", "range": (-3600, 3600)},
    "console": {"access": "ro"},
    "deskUse": {"access": "ro"},
    "fadeInMs": {"access": "rw", "permission": "admin", "range": (500, 10000)},
    "fadeOutMs": {"access": "rw", "permission": "admin", "range": (500, 10000)},
    "devices": {"access": "ro"},
    "chat": {"access": "ro"},
    "roomChat": {"access": "ro"},
    "appVersions": {"access": "ro"},
    "contact": {"access": "ro"},
    "contacts": {"access": "rw", "permission": "admin"},
    "countdownBuses": {"access": "ro"},
    "volumePresets": {"access": "rw", "permission": "admin"},
}

COMMANDS: dict[str, dict] = {
    "authenticate": {"permission": "any"},
    "enableConsoleInput": {"permission": "any"},
    "initializeConsole": {"permission": "any"},
    "setConsoleInputLevel": {"permission": "any"},
    "startFlow": {"permission": "admin"},
    "stopFlow": {"permission": "admin"},
    "extendAdminHold": {"permission": "admin"},
    "saveFlow": {"permission": "admin"},
    "deleteFlow": {"permission": "admin"},
    "startScheduledFlow": {"permission": "admin"},
    "skipFlow": {"permission": "admin"},
    "setTrackVolume": {"permission": "admin"},
    "addTrack": {"permission": "admin"},
    "renameTrack": {"permission": "admin"},
    "deleteTrack": {"permission": "admin"},
    "selectTrack": {"permission": "admin"},
    "matchTrackLevel": {"permission": "admin"},
    "stopLevelMatch": {"permission": "admin"},
    "resumeLevelMatch": {"permission": "admin"},
    "applyLevelMatch": {"permission": "admin"},
    "cancelLevelMatch": {"permission": "admin"},
    "revertLevelMatch": {"permission": "admin"},
    "chooseContact": {"permission": "admin"},
    "setCountdownBuses": {"permission": "admin"},
    "dismissDeskNote": {"permission": "admin"},
    "proveDevice": {"permission": "any"},
    "grantDeviceAdmin": {"permission": "admin"},
    "revokeDeviceAdmin": {"permission": "admin"},
    "forgetDevice": {"permission": "admin"},
    "sendChat": {"permission": "any"},
    "sendChatTo": {"permission": "admin"},
    "confirmOwnChat": {"permission": "any"},
    "confirmChat": {"permission": "admin"},
    "dismissChat": {"permission": "admin"},
    "moveVolume": {"permission": "admin"},
}


class C2S(str, Enum):
    """C2S event names"""
    HELLO = "hello"
    READ = "read"
    WRITE = "write"
    INVOKE = "invoke"


class S2C(str, Enum):
    """S2C event names"""
    READY = "ready"
    STATE = "state"
    REJECTED = "rejected"
    PING = "ping"


class HelloPayload(TypedDict):
    """
    First message after connecting. Identifies the client and declares the
    protocol version it speaks. The server answers with ready, then a full
    state.
    """
    client: str  # Human-readable device name shown to the admin, e.g. '본당 태블릿'
    protocolVersion: float
    deviceKey: str | None  # The device's public key: an EC P-256 key as SPKI DER, base64, its private half kept where the app cannot read it out (Android Keystore). The device then proves it with proveDevice, and is known by it rather than by its name; until it does, it is not listed, and if it does not, it is listed by its name. Null, or left out by an app from before keys, for a device known by its name only.
    showsChat: bool | None  # True when this client shows its person the chat attribute, so the broadcast room can write to it. Null, or left out, when it does not.


class ReadPayload(TypedDict):
    """
    Ask for every attribute value, for example after waking from background.
    There is no field selection: the whole state is small, and one shape is
    easier to keep honest than two.
    """
    pass


class ReadyPayload(TypedDict):
    """
    Answer to hello: what this server speaks and what it supports. When
    accepted is false the client is on an incompatible protocol version — it
    should tell the user to update. State still arrives, but writes and
    invokes are refused with protocolMismatch.
    """
    protocolVersion: float  # Version this server speaks
    accepted: bool
    attributes: list[str]  # Attributes this server implements. Hide controls for anything absent.
    commands: list[str]  # Commands this server implements. Hide controls for anything absent.
    songs: list[Song]  # Songs a user may select, with the names to show, in the order to show them. How many there are is the server's to say, so a client draws one control per entry rather than assuming a count — adding a song is then a server change alone. Fixed at boot.
    contact: Contact  # Who a client should tell the user to call when something is broken: the contact attribute as this hello was answered.
    challenge: str  # 32 random bytes, base64, new for each connection: a device that gave a key at hello signs them with proveDevice. A device without a key ignores it.


class RejectedPayload(TypedDict):
    """
    A write or invoke was refused. Sent only to the client that issued it, so
    it can say why instead of appearing to do nothing.
    """
    target: str  # Attribute or command name that was refused
    reason: RejectReason


class PingPayload(TypedDict):
    """
    Application-level heartbeat, carrying the server's own church time. A
    client draws 'now' from this rather than from its own clock — the point of
    the offset is that local clocks disagree, and a countdown drawn against a
    wrong one would be wrong in exactly the situation this exists for.
    """
    at: str  # Church time at the moment this was sent
    offsetSec: float  # The correction in force at that same moment, so standard time is recoverable exactly. A client holds the offset as an attribute too, but that one can have moved since this beat was sent — taking a stale one back out of `at` is how a clock ends up wrong by the size of the last correction.
