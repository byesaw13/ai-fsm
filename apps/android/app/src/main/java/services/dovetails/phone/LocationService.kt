package services.dovetails.phone

import android.Manifest
import android.annotation.SuppressLint
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper

/**
 * Truck GPS. Started while the activity is open, or later from [PhoneService]
 * only when the location grant is already held.
 */
class LocationService : Service() {
    /** Last fix actually enqueued. Not every reading, and not kept across process death. */
    private var lastSent: Logic.Fix? = null
    private var listening = false

    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            onFix(location)
        }

        @Deprecated("Empty so API 26-29 do not throw AbstractMethodError.")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}

        override fun onProviderEnabled(provider: String) {}

        override fun onProviderDisabled(provider: String) {}
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Not sticky. A revoked grant makes startForeground throw, and a sticky
        // restart would kill the process in a loop. PhoneService starts us again.
        if (!goForeground()) {
            stopSelf()
            return START_NOT_STICKY
        }
        requestUpdates()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        val lm = getSystemService(LocationManager::class.java)
        try {
            lm?.removeUpdates(listener)
        } catch (_: Exception) {
            // Already removed, or the provider is gone.
        }
        listening = false
        super.onDestroy()
    }

    /** False when Android refuses the location foreground service. Does not throw. */
    private fun goForeground(): Boolean {
        val n = Notifier.serviceNotification(this, "Sharing truck location")
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(Notifier.LOCATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
            } else {
                startForeground(Notifier.LOCATION_ID, n)
            }
            true
        } catch (_: SecurityException) {
            false
        }
    }

    @SuppressLint("MissingPermission")
    private fun requestUpdates() {
        if (listening) return
        if (!hasLocationPermission()) return
        val lm = getSystemService(LocationManager::class.java) ?: return
        var requested = false
        if (providerAvailable(lm, LocationManager.GPS_PROVIDER)) {
            requested = request(lm, LocationManager.GPS_PROVIDER) || requested
        }
        // FUSED_PROVIDER is API 31. minSdk is 26, so the constant stays inside this check.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && providerAvailable(lm, LocationManager.FUSED_PROVIDER)) {
            requested = request(lm, LocationManager.FUSED_PROVIDER) || requested
        }
        if (requested) listening = true
    }

    @SuppressLint("MissingPermission")
    private fun request(lm: LocationManager, provider: String): Boolean {
        return try {
            lm.requestLocationUpdates(provider, MIN_TIME_MS, MIN_DISTANCE_M, listener, Looper.getMainLooper())
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun onFix(location: Location) {
        if (!location.hasAccuracy() || location.accuracy > 50f) return
        // GPS and fused share one listener and can deliver out of order.
        val held = LastFix.current
        if (held != null && location.time < held.timeMs) return
        val fix = Logic.Fix(location.latitude, location.longitude, location.time, location.accuracy)
        LastFix.current = fix
        val previous = lastSent
        if (!Logic.shouldSendFix(previous, fix, movedMeters(previous, fix))) return
        lastSent = fix
        val queued = Logic.queuedLocation(Prefs(this).deviceId, "location_update", fix.timeMs, null, fix)
        Store.get(this).addEvent(queued.id, "location", queued.payload)
        PhoneService.start(this)
    }

    private fun hasLocationPermission(): Boolean =
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    companion object {
        private const val MIN_TIME_MS = 15_000L
        private const val MIN_DISTANCE_M = 0f

        /**
         * API 29+ needs background location. It does not exist before that, so fine location is enough.
         */
        fun gateOpen(context: Context): Boolean {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                return context.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) ==
                    PackageManager.PERMISSION_GRANTED
            }
            return context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED
        }

        /** No-op unless [gateOpen]. Android 14 throws if a background start lacks the grant. */
        fun startIfAllowed(context: Context) {
            if (!gateOpen(context)) return
            try {
                context.startForegroundService(Intent(context, LocationService::class.java))
            } catch (_: Exception) {
                // Android refused the start. Opening the app tries again.
            }
        }

        private fun providerAvailable(lm: LocationManager, name: String): Boolean {
            return try {
                name in lm.allProviders || lm.isProviderEnabled(name)
            } catch (_: Exception) {
                false
            }
        }

        private fun movedMeters(previous: Logic.Fix?, next: Logic.Fix): Double {
            if (previous == null) return 0.0
            val meters = FloatArray(1)
            Location.distanceBetween(previous.lat, previous.lng, next.lat, next.lng, meters)
            return meters[0].toDouble()
        }
    }
}
