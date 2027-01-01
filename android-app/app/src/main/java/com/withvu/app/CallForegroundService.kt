package com.withvu.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Android Foreground Service with `microphone` type (Android 14+ compliant).
 * Keeps WebRTC microphone capture and network threads alive when the user switches
 * to other apps, navigates to the Home screen, or locks the phone.
 */
class CallForegroundService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null
    private var audioManager: AudioManager? = null
    private var previousAudioMode: Int = AudioManager.MODE_NORMAL

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        val hasMicPermission = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED

        if (!hasMicPermission) {
            // Android 14+ throws SecurityException if microphone FGS starts without RECORD_AUDIO
            stopSelf()
            return START_NOT_STICKY
        }

        val roomName = intent?.getStringExtra(EXTRA_ROOM_NAME)
            ?.takeIf { it.isNotBlank() }
            ?: "Phòng gọi"

        val notification = buildCallNotification(roomName)
        val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        } else {
            0
        }

        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, serviceType)
        } catch (_: SecurityException) {
            stopSelf()
            return START_NOT_STICKY
        }

        acquireCallWakeLock()
        enterCommunicationAudioMode()

        return START_STICKY
    }

    override fun onDestroy() {
        releaseCallWakeLock()
        restoreAudioMode()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun acquireCallWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        wakeLock = pm.newWakeLock(
            PowerManager.PARTIAL_WAKE_LOCK,
            "WithVu::BackgroundCallWakeLock"
        ).apply {
            setReferenceCounted(false)
            // 6-hour safety timeout so battery is never leaked if the process crashes
            acquire(6 * 60 * 60 * 1000L)
        }
    }

    private fun releaseCallWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
            // Ignore release errors
        } finally {
            wakeLock = null
        }
    }

    private fun enterCommunicationAudioMode() {
        try {
            audioManager?.let { am ->
                if (am.mode != AudioManager.MODE_IN_COMMUNICATION) {
                    previousAudioMode = am.mode
                    am.mode = AudioManager.MODE_IN_COMMUNICATION
                }
            }
        } catch (_: Exception) {
            // Ignore audio routing errors on restricted OEM devices
        }
    }

    private fun restoreAudioMode() {
        try {
            audioManager?.let { am ->
                if (am.mode == AudioManager.MODE_IN_COMMUNICATION) {
                    am.mode = previousAudioMode
                }
            }
        } catch (_: Exception) {
            // Ignore restore errors
        }
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Cuộc gọi With Vu",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Giữ micro và âm thanh hoạt động khi chạy nền trong cuộc gọi With Vu"
            setShowBadge(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildCallNotification(roomName: String): Notification {
        val returnIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            returnIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_call_notification)
            .setContentTitle("With Vu — Đang trong cuộc gọi")
            .setContentText("Micro đang hoạt động tại $roomName • Chạm để quay lại")
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(pendingIntent)
            .build()
    }

    companion object {
        const val CHANNEL_ID = "withvu_active_call_channel"
        const val NOTIFICATION_ID = 4102
        const val ACTION_START = "com.withvu.app.action.START_CALL_SERVICE"
        const val ACTION_STOP = "com.withvu.app.action.STOP_CALL_SERVICE"
        const val EXTRA_ROOM_NAME = "room_name"

        fun start(context: Context, roomName: String) {
            val intent = Intent(context, CallForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_ROOM_NAME, roomName)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, CallForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            context.stopService(intent)
        }
    }
}
