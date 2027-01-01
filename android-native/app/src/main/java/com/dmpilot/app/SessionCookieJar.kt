package com.dmpilot.app

import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import java.util.concurrent.ConcurrentHashMap

internal class SessionCookieJar : CookieJar {
    private val values = ConcurrentHashMap<String, List<Cookie>>()

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        val now = System.currentTimeMillis()
        val merged = values[url.host].orEmpty()
            .filter { it.expiresAt > now }
            .toMutableList()
        cookies.forEach { incoming ->
            merged.removeAll {
                it.name == incoming.name &&
                    it.domain == incoming.domain &&
                    it.path == incoming.path
            }
            if (incoming.expiresAt > now) merged.add(incoming)
        }
        values[url.host] = merged
    }

    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        val valid = values[url.host].orEmpty()
            .filter { it.expiresAt > System.currentTimeMillis() }
        values[url.host] = valid
        return valid.filter { it.matches(url) }
    }

    @Synchronized
    fun clear() {
        values.clear()
    }
}