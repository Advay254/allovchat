package app.allovchat.client

import android.content.Context
import android.content.Intent

/** What the app remembers about the user's server and sign-in. Stored in the app's private storage. */
object Session {
    private fun prefs(c: Context) = c.getSharedPreferences("session", Context.MODE_PRIVATE)

    fun server(c: Context): String = prefs(c).getString("server", "") ?: ""
    fun token(c: Context): String = prefs(c).getString("token", "") ?: ""
    fun lastServer(c: Context): String = prefs(c).getString("last", "") ?: ""
    fun signedIn(c: Context): Boolean = server(c).isNotEmpty() && token(c).isNotEmpty()

    fun save(c: Context, server: String, token: String) {
        prefs(c).edit().putString("server", server).putString("token", token).putString("last", server).apply()
    }

    /** "Stay connected": keep the background connection open. On unless the person turns it off. */
    fun notifyOn(c: Context): Boolean = prefs(c).getBoolean("stay", true)

    fun setNotify(c: Context, on: Boolean) {
        prefs(c).edit().putBoolean("stay", on).apply()
    }

    /** True once the notification prompt has been shown, which is how a refusal that Android won't ask about again is told apart from "not asked yet". */
    fun askedNotifications(c: Context): Boolean = prefs(c).getBoolean("asked_notif", false)

    fun setAskedNotifications(c: Context) {
        prefs(c).edit().putBoolean("asked_notif", true).apply()
    }

    /** App lock: ask for a fingerprint, face or screen lock when the app is opened again after a while. Off until the person turns it on. */
    fun lockOn(c: Context): Boolean = prefs(c).getBoolean("lock", false)

    fun setLock(c: Context, on: Boolean) {
        prefs(c).edit().putBoolean("lock", on).apply()
    }

    /** Signs out on this phone: forgets the token, drops queued messages and stops the background connection. */
    fun clear(c: Context) {
        prefs(c).edit().remove("token").remove("server").remove("stay").apply()
        Outbox.clear(c)
        c.stopService(Intent(c, EventService::class.java))
    }
}

/** True while the app is on screen, so the background service doesn't announce what the person is already looking at. */
object AppState {
    @Volatile var foreground = false
}
