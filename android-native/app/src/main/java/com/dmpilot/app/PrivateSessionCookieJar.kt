package com.dmpilot.app

import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl

/**
 * Keeps the DM Pilot session cookie only in this app process.
 * Cookies are isolated by API host and can be cleared on every logout path.
 */
internal class PrivateSessionCookieJar : CookieJar {
    private val lock = Any()
    private val jar = mutableMapOf<String, List<Cookie>>()

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) = synchronized(lock) {
        val now = System.currentTimeMillis()
        val merged = (jar[url.host].orEmpty().filter { it.expiresAt > now } + cookies)
            .associateBy { Triple(it.name, it.domain, it.path) }
            .values
            .filter { it.expiresAt > now }
        jar[url.host] = merged
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> = synchronized(lock) {
        val now = System.currentTimeMillis()
        val valid = jar[url.host].orEmpty().filter { it.expiresAt > now && it.matches(url) }
        jar[url.host] = valid
        valid
    }

    fun clear() = synchronized(lock) { jar.clear() }
}
