package services.dovetails.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import services.dovetails.phone.Logic.SmsRow

class LogicTest {
    private val now = 1_800_000_000_000L

    @Test
    fun callTypesMapToWhatTheServerExpects() {
        assertEquals(Logic.CallKind("inbound", "answered"), Logic.callKind(1))
        assertEquals(Logic.CallKind("outbound", "answered"), Logic.callKind(2))
        assertEquals(Logic.CallKind("inbound", "missed"), Logic.callKind(3))
        assertEquals(Logic.CallKind("inbound", "voicemail"), Logic.callKind(4))
        assertEquals(Logic.CallKind("inbound", "rejected"), Logic.callKind(5))
        assertEquals(Logic.CallKind("inbound", "blocked"), Logic.callKind(6))
        assertNull(Logic.callKind(99))
    }

    @Test
    fun onlyReceivedAndSentTextsAreUploaded() {
        assertEquals("in", Logic.smsDirection(1))
        assertEquals("out", Logic.smsDirection(2))
        assertNull(Logic.smsDirection(3)) // draft
        assertNull(Logic.smsDirection(5)) // failed
    }

    @Test
    fun checkpointAdvancesPastFinishedTexts() {
        val rows = listOf(SmsRow(11, 1, now), SmsRow(12, 2, now), SmsRow(13, 3, now))
        assertEquals(13, Logic.nextSmsCheckpoint(rows, 10, now))
    }

    @Test
    fun checkpointStopsInFrontOfATextStillSending() {
        val rows = listOf(SmsRow(11, 1, now), SmsRow(12, 4, now - 1000), SmsRow(13, 1, now))
        assertEquals(11, Logic.nextSmsCheckpoint(rows, 10, now))
    }

    @Test
    fun checkpointGivesUpOnATextStuckSending() {
        val stuck = now - Logic.IN_FLIGHT_GRACE_MS - 1
        val rows = listOf(SmsRow(12, 6, stuck), SmsRow(13, 1, now))
        assertEquals(13, Logic.nextSmsCheckpoint(rows, 10, now))
    }

    @Test
    fun checkpointNeverMovesBackwards() {
        assertEquals(50, Logic.nextSmsCheckpoint(emptyList(), 50, now))
        assertEquals(50, Logic.nextSmsCheckpoint(listOf(SmsRow(40, 1, now)), 50, now))
    }

    @Test
    fun eventIdsAreStable() {
        assertEquals("dev:call:5:123", Logic.eventId("dev", "call", 5, 123))
    }

    @Test
    fun shortCodesAndEmailsAreNotPhoneNumbers() {
        assertTrue(Logic.isPhoneNumber("+1 (603) 555-0142"))
        assertFalse(Logic.isPhoneNumber("72975"))
        assertFalse(Logic.isPhoneNumber("someone1234567@example.com"))
        assertFalse(Logic.isPhoneNumber(null))
    }

    @Test
    fun backoffGrowsAndCaps() {
        assertEquals(30_000L, Logic.backoffMs(0))
        assertEquals(60_000L, Logic.backoffMs(1))
        assertEquals(30 * 60 * 1000L, Logic.backoffMs(20))
    }

    @Test
    fun serverUrlRequiresHttpsOutsideTheHouse() {
        assertEquals("https://app.example.com", Logic.normalizeServerUrl(" app.example.com/ "))
        assertEquals("https://app.example.com", Logic.normalizeServerUrl("https://app.example.com"))
        assertEquals("http://garonhome.local:3000", Logic.normalizeServerUrl("http://garonhome.local:3000"))
        assertEquals("http://192.168.1.20:3000", Logic.normalizeServerUrl("http://192.168.1.20:3000"))
        assertNull(Logic.normalizeServerUrl("http://app.example.com"))
        assertNull(Logic.normalizeServerUrl("ftp://x"))
        assertNull(Logic.normalizeServerUrl(""))
    }

    @Test
    fun aMultipartTextIsSentOnlyWhenEveryPartWent() {
        var s = Logic.SendState(partsTotal = 2)
        assertNull(s.outcome)
        s = s.withPart(true)
        assertNull(s.outcome)
        s = s.withPart(true)
        assertEquals("sent", s.outcome)
        assertEquals("failed", Logic.SendState(2).withPart(true).withPart(false).outcome)
    }

    // Picture and group texts (MMS)

    @Test
    fun mmsReceivedAndSentAreUploadedButNotPendingOnes() {
        assertEquals("in", Logic.mmsDirection(Logic.MmsRow(1, Logic.MMS_INBOX, 132, now)))
        assertEquals("out", Logic.mmsDirection(Logic.MmsRow(2, Logic.MMS_SENT, 128, now)))
        assertNull(Logic.mmsDirection(Logic.MmsRow(3, Logic.MMS_INBOX, Logic.MMS_NOTIFICATION_IND, now)))
        assertNull(Logic.mmsDirection(Logic.MmsRow(4, Logic.MMS_OUTBOX, 128, now)))
        assertNull(Logic.mmsDirection(Logic.MmsRow(5, Logic.MMS_DRAFTS, 128, now)))
    }

    @Test
    fun mmsDatesAreSeconds() {
        assertEquals(1_800_000_000_000L, Logic.mmsDateMs(1_800_000_000L))
    }

    @Test
    fun mmsDraftsAndDownloadsAreRevisitedNotSkippedAndDoNotHoldBackLaterTexts() {
        val rows = listOf(
            Logic.MmsRow(11, Logic.MMS_INBOX, 132, now),
            Logic.MmsRow(12, Logic.MMS_DRAFTS, 128, now),
            Logic.MmsRow(13, Logic.MMS_INBOX, Logic.MMS_NOTIFICATION_IND, now),
            Logic.MmsRow(14, Logic.MMS_INBOX, 132, now),
        )
        val plan = Logic.planMms(rows, emptyMap(), 10, now)
        assertEquals(listOf(11L, 14L), plan.upload.map { it.id })
        assertEquals(mapOf(12L to now, 13L to now), plan.revisit)
        assertEquals(14, plan.checkpoint)
    }

    @Test
    fun mmsDraftThatIsSentLaterUnderTheSameIdIsUploaded() {
        val later = now + 60_000
        val plan = Logic.planMms(listOf(Logic.MmsRow(12, Logic.MMS_SENT, 128, later)), mapOf(12L to now), 14, later)
        assertEquals(listOf(12L), plan.upload.map { it.id })
        assertTrue(plan.revisit.isEmpty())
        assertEquals(14, plan.checkpoint) // never moves back
    }

    @Test
    fun mmsRevisitGivesUpAfterADayAndDropsDeletedDrafts() {
        val late = now + Logic.MMS_REVISIT_MS + 1
        val stale = Logic.planMms(listOf(Logic.MmsRow(12, Logic.MMS_DRAFTS, 128, now)), mapOf(12L to now), 14, late)
        assertTrue(stale.revisit.isEmpty())
        val deleted = Logic.planMms(emptyList(), mapOf(12L to now), 14, now + 1000)
        assertTrue(deleted.revisit.isEmpty())
        assertEquals(14, deleted.checkpoint)
    }

    @Test
    fun mmsSenderAndRecipientsComeFromTheAddressTypes() {
        val addrs = listOf(
            Logic.MmsAddr("+16035550199", Logic.MMS_ADDR_FROM),
            Logic.MmsAddr("+16035550100", Logic.MMS_ADDR_TO),
            Logic.MmsAddr("insert-address-token", Logic.MMS_ADDR_TO),
            Logic.MmsAddr("(603) 555-0101", Logic.MMS_ADDR_CC),
            Logic.MmsAddr("6035550100", Logic.MMS_ADDR_TO), // same number again, other format
        )
        assertEquals("+16035550199", Logic.mmsSender(addrs))
        assertEquals(listOf("+16035550100", "(603) 555-0101"), Logic.mmsRecipients(addrs))
        assertNull(Logic.mmsSender(listOf(Logic.MmsAddr("insert-address-token", Logic.MMS_ADDR_FROM))))
    }

    @Test
    fun mmsBodyKeepsTheWordsAndNotesPhotos() {
        assertEquals("Here is the leak [photo]", Logic.mmsBody(listOf("Here is the leak"), 1, 0, false))
        assertEquals("[2 photos]", Logic.mmsBody(emptyList(), 2, 0, false))
        assertEquals("[Group text] See you at 3", Logic.mmsBody(listOf(" See you at 3 "), 0, 0, true))
        assertEquals("Line one\nLine two [attachment]", Logic.mmsBody(listOf("Line one", "Line two"), 0, 1, false))
        assertNull(Logic.mmsBody(listOf("  "), 0, 0, false))
    }

    // Truck radios and GPS fixes

    @Test
    fun headphonesAreNotATruck() {
        assertNull(Logic.vehicleEventKind("AA:BB:CC:DD:EE:FF", true))
        assertNull(Logic.vehicleEventKind("AA:BB:CC:DD:EE:FF", false))
    }

    @Test
    fun ramRadioConnectsAndDisconnects() {
        assertEquals("vehicle_connect", Logic.vehicleEventKind("00:22:A0:A6:49:0D", true))
        assertEquals("vehicle_disconnect", Logic.vehicleEventKind("00:22:A0:A6:49:0D", false))
    }

    @Test
    fun lowercaseRamMacStillMatches() {
        assertEquals("vehicle_connect", Logic.vehicleEventKind("00:22:a0:a6:49:0d", true))
    }

    @Test
    fun gmcRadioConnects() {
        assertEquals("vehicle_connect", Logic.vehicleEventKind("30:C3:D9:19:1E:C3", true))
    }

    @Test
    fun aMissingMacIsNotATruck() {
        assertNull(Logic.vehicleEventKind(null, true))
        assertNull(Logic.vehicleEventKind(null, false))
    }

    @Test
    fun aCoarseFixIsNotSent() {
        val coarse = Logic.Fix(43.0, -72.0, now, 80f)
        assertFalse(Logic.shouldSendFix(null, coarse, 0.0))
    }

    @Test
    fun theFirstAccurateFixIsSent() {
        val first = Logic.Fix(43.0, -72.0, now, 10f)
        assertTrue(Logic.shouldSendFix(null, first, 0.0))
    }

    @Test
    fun aFixTenSecondsLaterIsNotSentEvenIfItMovedFar() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.001, -72.001, now + 10_000L, 10f)
        assertFalse(Logic.shouldSendFix(previous, next, 100.0))
    }

    @Test
    fun aFixTwentySecondsLaterThatMovedFortyMetersIsSent() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.001, -72.001, now + 20_000L, 10f)
        assertTrue(Logic.shouldSendFix(previous, next, 40.0))
    }

    @Test
    fun aFixSixtySecondsLaterThatMovedFifteenMetersIsSent() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.0001, -72.0001, now + 60_000L, 10f)
        assertTrue(Logic.shouldSendFix(previous, next, 15.0))
    }

    @Test
    fun aFixSixtySecondsLaterThatBarelyMovedIsNotSent() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.00005, -72.00005, now + 60_000L, 10f)
        assertFalse(Logic.shouldSendFix(previous, next, 5.0))
    }

    @Test
    fun accuracyOfExactlyFiftyMetersIsSent() {
        val fix = Logic.Fix(43.0, -72.0, now, 50f)
        assertTrue(Logic.shouldSendFix(null, fix, 0.0))
    }

    @Test
    fun accuracyJustOverFiftyMetersIsNotSent() {
        val fix = Logic.Fix(43.0, -72.0, now, 50.1f)
        assertFalse(Logic.shouldSendFix(null, fix, 0.0))
    }

    @Test
    fun aFixAtExactlyFifteenSecondsThatMovedFortyMetersIsSent() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.001, -72.001, now + 15_000L, 10f)
        assertTrue(Logic.shouldSendFix(previous, next, 40.0))
    }

    @Test
    fun aFixOneMillisecondBeforeFifteenSecondsIsNotSentEvenIfItMovedFar() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.001, -72.001, now + 14_999L, 10f)
        assertFalse(Logic.shouldSendFix(previous, next, 100.0))
    }

    @Test
    fun aFixThatMovedJustUnderFortyMetersIsNotSent() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.001, -72.001, now + 20_000L, 10f)
        assertFalse(Logic.shouldSendFix(previous, next, 39.9))
    }

    @Test
    fun aFixOneMillisecondBeforeOneMinuteIsNotSentEvenIfItDrifted() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.0001, -72.0001, now + 59_999L, 10f)
        assertFalse(Logic.shouldSendFix(previous, next, 15.0))
    }

    @Test
    fun aFixAtOneMinuteThatMovedJustUnderFifteenMetersIsNotSent() {
        val previous = Logic.Fix(43.0, -72.0, now, 10f)
        val next = Logic.Fix(43.0001, -72.0001, now + 60_000L, 10f)
        assertFalse(Logic.shouldSendFix(previous, next, 14.9))
    }

    @Test
    fun connectPayloadHasTheRadioTheFixAndAStableId() {
        val mac = "00:22:A0:A6:49:0D"
        val fix = Logic.Fix(43.0, -72.0, now, 10f)
        val queued = Logic.queuedLocation("dev", "vehicle_connect", now, mac, fix)
        assertEquals(Logic.eventId("dev", "vehicle_connect", 0, now), queued.id)
        assertTrue(queued.payload.contains("\"id\":\"${queued.id}\""))
        assertTrue(queued.payload.contains("\"kind\":\"vehicle_connect\""))
        assertTrue(queued.payload.contains(Logic.iso(now)))
        assertTrue(queued.payload.contains(mac))
        assertTrue(queued.payload.contains("\"latitude\":43.0"))
        assertTrue(queued.payload.contains("\"longitude\":-72.0"))
    }

    @Test
    fun disconnectWithAnAccurateFixContainsCoordinates() {
        val fix = Logic.Fix(43.5, -72.25, now, 50f)
        val queued = Logic.queuedLocation("dev", "vehicle_disconnect", now, "30:C3:D9:19:1E:C3", fix)
        assertTrue(queued.payload.contains("\"latitude\":43.5"))
        assertTrue(queued.payload.contains("\"longitude\":-72.25"))
        assertTrue(queued.payload.contains("30:C3:D9:19:1E:C3"))
    }

    @Test
    fun disconnectWithANullFixHasNoLatitude() {
        val queued = Logic.queuedLocation("dev", "vehicle_disconnect", now, "00:22:A0:A6:49:0D", null)
        assertFalse(queued.payload.contains("latitude"))
        assertFalse(queued.payload.contains("longitude"))
        assertTrue(queued.payload.contains("\"kind\":\"vehicle_disconnect\""))
        assertTrue(queued.payload.contains("00:22:A0:A6:49:0D"))
    }

    @Test
    fun disconnectWithAccuracy80HasNoLatitude() {
        val coarse = Logic.Fix(43.0, -72.0, now, 80f)
        val queued = Logic.queuedLocation("dev", "vehicle_disconnect", now, "00:22:A0:A6:49:0D", coarse)
        assertFalse(queued.payload.contains("latitude"))
        assertFalse(queued.payload.contains("43.0"))
        assertTrue(queued.payload.contains("\"kind\":\"vehicle_disconnect\""))
    }

    @Test
    fun aLocationUpdateWithoutAnAccurateFixStillReturnsAPayload() {
        val coarse = Logic.Fix(43.0, -72.0, now, 80f)
        val queued = Logic.queuedLocation("dev", "location_update", now, null, coarse)
        assertEquals(Logic.eventId("dev", "location_update", 0, now), queued.id)
        assertTrue(queued.payload.contains("\"kind\":\"location_update\""))
        assertFalse(queued.payload.contains("latitude"))
        assertFalse(queued.payload.contains("vehicle_bluetooth"))
    }

    @Test
    fun payloadDoesNotNameThePersonOrTheDevice() {
        val fix = Logic.Fix(43.0, -72.0, now, 10f)
        val queued = Logic.queuedLocation("dev", "vehicle_connect", now, "00:22:A0:A6:49:0D", fix)
        assertFalse(queued.payload.contains("person"))
        assertFalse(queued.payload.contains("device_id"))
        assertFalse(queued.payload.contains("external_id"))
        assertFalse(queued.payload.contains("recordOnly"))
    }
}
