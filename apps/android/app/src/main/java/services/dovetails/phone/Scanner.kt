package services.dovetails.phone

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CallLog
import org.json.JSONObject

/**
 * Reads the phone's own SMS, MMS and call logs from the last checkpoint and queues
 * what it finds. The system logs are the source of truth, so a text or call
 * that arrived while this app was stopped is still picked up.
 */
class Scanner(private val context: Context, private val prefs: Prefs, private val store: Store) {

    private fun granted(permission: String) =
        context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    fun scanAll() {
        if (granted(Manifest.permission.READ_SMS)) {
            scanSms()
            scanMms()
        }
        if (granted(Manifest.permission.READ_CALL_LOG)) scanCalls()
    }

    private fun backfillStartMs() = System.currentTimeMillis() - Prefs.BACKFILL_DAYS * 24L * 3600 * 1000

    /** First scan only: the newest row older than the backfill window, so history before it is skipped. */
    private fun baselineId(uri: Uri, idCol: String, dateCol: String): Long =
        context.contentResolver.query(
            uri, arrayOf(idCol), "$dateCol <= ?", arrayOf(backfillStartMs().toString()), "$idCol DESC",
        )?.use { c -> if (c.moveToFirst()) c.getLong(0) else 0L } ?: 0L

    private fun scanSms() {
        val uri = Uri.parse("content://sms")
        if (prefs.smsCheckpoint < 0) prefs.smsCheckpoint = baselineId(uri, "_id", "date")
        val start = prefs.smsCheckpoint
        val rows = mutableListOf<Logic.SmsRow>()
        context.contentResolver.query(
            uri,
            arrayOf("_id", "type", "address", "body", "date"),
            "_id > ?", arrayOf(start.toString()), "_id ASC",
        )?.use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val type = c.getInt(1)
                val address = c.getString(2)
                val body = c.getString(3) ?: ""
                val date = c.getLong(4)
                rows += Logic.SmsRow(id, type, date)
                val direction = Logic.smsDirection(type) ?: continue
                if (!Logic.isPhoneNumber(address) || body.isBlank()) continue
                val eventId = Logic.eventId(prefs.deviceId, "sms", id, date)
                if (direction == "in") {
                    store.addEvent(
                        eventId, "sms_in",
                        JSONObject()
                            .put("phone", address)
                            .put("message", body.take(2000))
                            .put("external_id", "phone-sms-in:$eventId")
                            .toString(),
                    )
                } else {
                    store.addEvent(
                        eventId, "sms_out",
                        JSONObject()
                            .put("id", eventId)
                            .put("phone", address)
                            .put("body", body.take(5000))
                            .put("sent_at", Logic.iso(date))
                            .toString(),
                    )
                }
            }
        }
        prefs.smsCheckpoint = Logic.nextSmsCheckpoint(rows, start, System.currentTimeMillis())
    }

    /**
     * Picture texts, group texts and long texts the carrier turned into MMS.
     * They live apart from plain SMS: rows in content://mms, words and photos
     * in its parts, numbers in its addresses. Same queue and same server
     * routes as SMS, so the FSM treats them as ordinary texts.
     */
    private fun scanMms() {
        val uri = Uri.parse("content://mms")
        if (prefs.mmsCheckpoint < 0) {
            // MMS dates are seconds.
            prefs.mmsCheckpoint = context.contentResolver.query(
                uri, arrayOf("_id"), "date <= ?", arrayOf((backfillStartMs() / 1000).toString()), "_id DESC",
            )?.use { c -> if (c.moveToFirst()) c.getLong(0) else 0L } ?: 0L
        }
        val start = prefs.mmsCheckpoint
        val revisit = prefs.mmsRevisit
        val rows = mutableListOf<Logic.MmsRow>()
        val columns = arrayOf("_id", "msg_box", "m_type", "date")
        fun read(selection: String, args: Array<String>) {
            context.contentResolver.query(uri, columns, selection, args, "_id ASC")?.use { c ->
                while (c.moveToNext()) {
                    rows += Logic.MmsRow(c.getLong(0), c.getInt(1), c.getInt(2), Logic.mmsDateMs(c.getLong(3)))
                }
            }
        }
        read("_id > ?", arrayOf(start.toString()))
        if (revisit.isNotEmpty()) {
            read("_id IN (${revisit.keys.joinToString(",") { "?" }})", revisit.keys.map { it.toString() }.toTypedArray())
        }
        val plan = Logic.planMms(rows, revisit, start, System.currentTimeMillis())
        for (row in plan.upload) {
            val direction = Logic.mmsDirection(row) ?: continue
            val addrs = mmsAddresses(row.id)
            val parts = mmsParts(row.id)
            val sender = Logic.mmsSender(addrs)
            val recipients = Logic.mmsRecipients(addrs)
            // A group text lists more than one "to" number; a picture text to or from one person lists one.
            val group = recipients.size > 1
            val body = Logic.mmsBody(parts.texts, parts.images, parts.other, group) ?: continue
            val eventId = Logic.eventId(prefs.deviceId, "mms", row.id, row.dateMs)
            if (direction == "in") {
                if (sender == null) continue
                store.addEvent(
                    eventId, "sms_in",
                    JSONObject()
                        .put("phone", sender)
                        .put("message", body.take(2000))
                        .put("external_id", "phone-sms-in:$eventId")
                        .toString(),
                )
            } else {
                recipients.forEachIndexed { i, to ->
                    val id = if (recipients.size == 1) eventId else "$eventId:$i"
                    store.addEvent(
                        id, "sms_out",
                        JSONObject()
                            .put("id", id)
                            .put("phone", to)
                            .put("body", body.take(5000))
                            .put("sent_at", Logic.iso(row.dateMs))
                            .toString(),
                    )
                }
            }
        }
        // Queue first, then move the checkpoint and the revisit list.
        prefs.mmsRevisit = plan.revisit
        prefs.mmsCheckpoint = plan.checkpoint
    }

    private fun mmsAddresses(mmsId: Long): List<Logic.MmsAddr> {
        val out = mutableListOf<Logic.MmsAddr>()
        context.contentResolver.query(
            Uri.parse("content://mms/$mmsId/addr"), arrayOf("address", "type"), null, null, null,
        )?.use { c ->
            while (c.moveToNext()) {
                val address = c.getString(0) ?: continue
                out += Logic.MmsAddr(address, c.getInt(1))
            }
        }
        return out
    }

    private class MmsParts(val texts: List<String>, val images: Int, val other: Int)

    private fun mmsParts(mmsId: Long): MmsParts {
        val texts = mutableListOf<String>()
        var images = 0
        var other = 0
        context.contentResolver.query(
            Uri.parse("content://mms/part"), arrayOf("_id", "ct", "text"), "mid = ?", arrayOf(mmsId.toString()), null,
        )?.use { c ->
            while (c.moveToNext()) {
                val partId = c.getLong(0)
                val type = (c.getString(1) ?: "").lowercase()
                when {
                    type == "application/smil" -> Unit // layout, not content
                    type == "text/plain" -> {
                        val inline = c.getString(2)
                        val text = inline ?: try {
                            context.contentResolver.openInputStream(Uri.parse("content://mms/part/$partId"))
                                ?.use { it.readBytes().toString(Charsets.UTF_8) }
                        } catch (_: Exception) {
                            null
                        }
                        if (!text.isNullOrBlank()) texts += text
                    }
                    type.startsWith("image/") -> images++
                    else -> other++
                }
            }
        }
        return MmsParts(texts, images, other)
    }

    private fun scanCalls() {
        val uri = CallLog.Calls.CONTENT_URI
        if (prefs.callCheckpoint < 0) prefs.callCheckpoint = baselineId(uri, CallLog.Calls._ID, CallLog.Calls.DATE)
        var checkpoint = prefs.callCheckpoint
        context.contentResolver.query(
            uri,
            arrayOf(CallLog.Calls._ID, CallLog.Calls.NUMBER, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION),
            "${CallLog.Calls._ID} > ?", arrayOf(checkpoint.toString()), "${CallLog.Calls._ID} ASC",
        )?.use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                checkpoint = maxOf(checkpoint, id)
                val number = c.getString(1)
                val kind = Logic.callKind(c.getInt(2)) ?: continue
                if (!Logic.isPhoneNumber(number)) continue
                val date = c.getLong(3)
                val eventId = Logic.eventId(prefs.deviceId, "call", id, date)
                store.addEvent(
                    eventId, "call",
                    JSONObject()
                        .put("id", eventId)
                        .put("phone", number)
                        .put("direction", kind.direction)
                        .put("result", kind.result)
                        .put("started_at", Logic.iso(date))
                        .put("duration_seconds", c.getLong(4).coerceIn(0, 86_400))
                        .toString(),
                )
            }
        }
        prefs.callCheckpoint = checkpoint
    }
}
