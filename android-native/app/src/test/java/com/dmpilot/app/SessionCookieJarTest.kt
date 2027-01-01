package com.dmpilot.app

import okhttp3.Cookie
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionCookieJarTest {
    private val url = "https://dm-pilot.example/api/status".toHttpUrl()

    private fun cookie(value: String, expiresAt: Long = System.currentTimeMillis() + 60_000) =
        Cookie.Builder()
            .name("dm_pilot.sid")
            .value(value)
            .hostOnlyDomain(url.host)
            .path("/")
            .httpOnly()
            .secure()
            .expiresAt(expiresAt)
            .build()

    @Test
    fun keepsSessionCookieWhenResponseHasNoCookieHeader() {
        val jar = SessionCookieJar()
        jar.saveFromResponse(url, listOf(cookie("session-a")))
        jar.saveFromResponse(url, emptyList())

        assertEquals("session-a", jar.loadForRequest(url).single().value)
    }

    @Test
    fun replacesCookieWithSameNameDomainAndPath() {
        val jar = SessionCookieJar()
        jar.saveFromResponse(url, listOf(cookie("old")))
        jar.saveFromResponse(url, listOf(cookie("new")))

        val saved = jar.loadForRequest(url)
        assertEquals(1, saved.size)
        assertEquals("new", saved.single().value)
    }

    @Test
    fun removesExpiredCookieUpdate() {
        val jar = SessionCookieJar()
        jar.saveFromResponse(url, listOf(cookie("session-a")))
        jar.saveFromResponse(url, listOf(cookie("expired", System.currentTimeMillis() - 1)))

        assertTrue(jar.loadForRequest(url).isEmpty())
    }
}