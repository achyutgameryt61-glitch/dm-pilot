package com.dmpilot.app

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.json.JSONArray
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

data class InstagramAccountOption(val id:String, val username:String?)
data class DashboardStatus(val connected:Boolean, val username:String?, val accountId:String?)
data class InboxMessage(val id:String, val sender:String, val text:String, val time:String)
data class InboxPage(val messages:List<InboxMessage>, val hasMore:Boolean, val nextCursor:String?)
data class AnalyticsSummary(val received:Int, val replied:Int)
data class ReadinessCheck(val label:String, val ready:Boolean)
data class AutomationSummary(val enabled:Boolean, val canEnable:Boolean, val summary:String, val checks:List<ReadinessCheck>)

class DmPilotApi {
    private val base = BuildConfig.API_BASE_URL.trimEnd('/')
    private val cookies = PrivateSessionCookieJar()
    private val client = OkHttpClient.Builder().cookieJar(cookies).connectTimeout(20, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).build()
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    private fun fetchCsrfToken(): String {
        val tokenRequest = Request.Builder().url(base + "/api/csrf-token")
            .header("Accept", "application/json")
            .header("Origin", base)
            .header("Sec-Fetch-Site", "same-origin")
            .get()
            .build()
        val tokenResponse = client.newCall(tokenRequest).execute()
        val tokenCode = tokenResponse.code
        val tokenSuccess = tokenResponse.isSuccessful
        val tokenText = tokenResponse.use { it.body?.string().orEmpty() }
        if (!tokenSuccess) throw IOException("Could not obtain a secure request token (" + tokenCode + ").")
        val token = try { JSONObject(tokenText).optString("csrfToken") } catch(_:Exception) { "" }
        if (!token.matches(Regex("^[a-f0-9]{64}$"))) {
            throw IOException("The server returned an invalid security token.")
        }
        return token
    }

    private fun request(path:String, method:String="GET", body:JSONObject?=null): JSONObject {
        val builder = Request.Builder().url(base + path)
            .header("Accept", "application/json")
            .header("Origin", base)
            .header("Sec-Fetch-Site", "same-origin")
        if(method == "POST") {
            builder.header("X-CSRF-Token", fetchCsrfToken())
            builder.post((body ?: JSONObject()).toString().toRequestBody(jsonType))
        }
        val response = client.newCall(builder.build()).execute()
        val statusCode = response.code
        val successful = response.isSuccessful
        val text = response.use { it.body?.string().orEmpty() }
        if(!successful) {
            val message = try { JSONObject(text).optString("error", "Request failed (" + statusCode + ")") } catch(_:Exception) { "Request failed (" + statusCode + ")" }
            throw IOException(message)
        }
        return if(text.isBlank()) JSONObject() else JSONObject(text)
    }

    suspend fun ownerLoginAvailable() = withContext(Dispatchers.IO) {
        request("/api/owner/status").optBoolean("required")
    }
    suspend fun loginOwner(password:String) = withContext(Dispatchers.IO) { request("/api/owner/login", "POST", JSONObject().put("password", password)) }
    suspend fun loginCustomer(email:String, password:String) = withContext(Dispatchers.IO) {
        request("/api/customer/login", "POST", JSONObject().put("email", email).put("password", password))
    }
    suspend fun registerCustomer(email:String, password:String) = withContext(Dispatchers.IO) {
        request("/api/customer/register", "POST", JSONObject().put("email", email).put("password", password))
    }
    suspend fun requestPasswordReset(email:String) = withContext(Dispatchers.IO) {
        request("/api/customer/password-reset/request", "POST", JSONObject().put("email", email))
    }
    suspend fun resendVerificationEmail(email:String) = withContext(Dispatchers.IO) {
        request("/api/customer/verification/resend", "POST", JSONObject().put("email", email))
    }
    suspend fun logout() = withContext(Dispatchers.IO) {
        try {
            request("/api/customer/logout", "POST", JSONObject())
        } finally {
            // Never retain a previous customer's cookie locally if the
            // network is unavailable while signing out.
            cookies.clear()
        }
    }
    suspend fun availableAccounts() = withContext(Dispatchers.IO) {
        val arr=request("/api/accounts/available").optJSONArray("accounts") ?: JSONArray()
        (0 until arr.length()).map { i -> arr.getJSONObject(i).let { InstagramAccountOption(it.optString("id"), it.optString("username").takeIf { name -> name.isNotBlank() && name!="null" }) } }
    }
    suspend fun selectAccount(id:String) = withContext(Dispatchers.IO) {
        request("/api/accounts/select", "POST", JSONObject().put("accountId", id))
    }
    suspend fun status() = withContext(Dispatchers.IO) {
        val j=request("/api/status")
        DashboardStatus(j.optBoolean("connected"), j.optString("username").takeIf { it.isNotBlank() && it!="null" }, j.optString("accountId").takeIf { it.isNotBlank() && it!="null" })
    }
    suspend fun inbox(before:String? = null) = withContext(Dispatchers.IO) {
        val path = if (before.isNullOrBlank()) {
            "/api/inbox?limit=50"
        } else {
            "/api/inbox?limit=50&before=" + java.net.URLEncoder.encode(before, "UTF-8")
        }
        val j=request(path)
        val arr=j.optJSONArray("messages") ?: JSONArray()
        val messages=(0 until arr.length()).map { i ->
            val m=arr.getJSONObject(i)
            InboxMessage(
                m.optString("id"),
                m.optString("senderId","Instagram user"),
                m.optString("text",""),
                m.optString("receivedAt","")
            )
        }
        InboxPage(
            messages = messages,
            hasMore = j.optBoolean("hasMore"),
            nextCursor = j.optString("nextCursor").takeIf { it.isNotBlank() && it!="null" }
        )
    }
    suspend fun analytics() = withContext(Dispatchers.IO) {
        val j=request("/api/analytics").optJSONObject("analytics") ?: JSONObject()
        AnalyticsSummary(j.optInt("totalMessages"), j.optInt("totalReplies"))
    }
    suspend fun instructions() = withContext(Dispatchers.IO) { request("/api/instructions").optString("instructions", "") }
    suspend fun saveInstructions(value:String) = withContext(Dispatchers.IO) { request("/api/instructions", "POST", JSONObject().put("instructions", value)) }
    suspend fun enableAutomation() = withContext(Dispatchers.IO) { request("/api/automation/enable", "POST", JSONObject()) }
    suspend fun disableAutomation() = withContext(Dispatchers.IO) { request("/api/automation/disable", "POST", JSONObject()) }
    suspend fun automation() = withContext(Dispatchers.IO) {
        val r=request("/api/automation/status").optJSONObject("readiness") ?: JSONObject()
        val raw=r.optJSONArray("checks") ?: JSONArray()
        val checks=(0 until raw.length()).map { i -> raw.getJSONObject(i).let { ReadinessCheck(it.optString("label"),it.optBoolean("ready")) } }
        AutomationSummary(r.optBoolean("automationEnabled"),r.optBoolean("canEnable"),r.optString("summary"),checks)
    }
}
