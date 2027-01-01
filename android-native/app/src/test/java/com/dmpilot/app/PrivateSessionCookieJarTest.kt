package com.dmpilot.app

import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PrivateSessionCookieJarTest {
    private val apiUrl = "https://dm-pilot.example.test/api/status".toHttpUrl()

    private fun sessionCookie(value: String, expiresAt: Long = System.currentTimeMillis() + 60_000) =
        Cookie.Builder()
            .name("dm_pilot.sid")
            .value(value)
            .hostOnlyDomain(apiUrl.host)
            .path("/")
            .httpOnly()
            .secure()
            .expiresAt(expiresAt)
            .build()

    @Test
    fun savesAndSendsSessionCookieOnlyToItsApiHost() {
        val jar = PrivateSessionCookieJar()
        jar.saveFromResponse(apiUrl, listOf(sessionCookie("customer-a")))

        assertEquals("customer-a", jar.loadForRequest(apiUrl).single().value)
        assertTrue(jar.loadForRequest("https://other.example.test/api/status".toHttpUrl()).isEmpty())
    }

    @Test
    fun replacesOldSessionAndClearsItOnLogout() {
        val jar = PrivateSessionCookieJar()
        jar.saveFromResponse(apiUrl, listOf(sessionCookie("customer-a")))
        jar.saveFromResponse(apiUrl, listOf(sessionCookie("customer-b")))

        assertEquals("customer-b", jar.loadForRequest(apiUrl).single().value)
        jar.clear()
        assertTrue(jar.loadForRequest(apiUrl).isEmpty())
    }

    @Test
    fun doesNotRetainExpiredCookies() {
        val jar = PrivateSessionCookieJar()
        jar.saveFromResponse(apiUrl, listOf(sessionCookie("expired", System.currentTimeMillis() - 1_000)))

        assertTrue(jar.loadForRequest(apiUrl).isEmpty())
    }
}
