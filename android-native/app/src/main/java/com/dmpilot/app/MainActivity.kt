package com.dmpilot.app

import android.os.Bundle
import android.content.Intent
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Analytics
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private val Ink = Color(0xFF090B12)
private val Panel = Color(0xFF111522)
private val Violet = Color(0xFF8B7CFF)
private val Muted = Color(0xFF9299AC)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val api = DmPilotApi()
        setContent { MaterialTheme(colorScheme = darkColorScheme(primary = Violet, background = Ink, surface = Panel)) { PilotApp(api) } }
    }
}

@Composable
private fun PilotApp(api: DmPilotApi) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val refreshMutex = remember { Mutex() }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var authMode by remember { mutableStateOf("customer") }
    var ownerLoginAvailable by remember { mutableStateOf(false) }
    var loggedIn by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var page by remember { mutableStateOf("Home") }
    var status by remember { mutableStateOf<DashboardStatus?>(null) }
    var accounts by remember { mutableStateOf<List<InstagramAccountOption>>(emptyList()) }
    var accountsLoaded by remember { mutableStateOf(false) }
    var inbox by remember { mutableStateOf<List<InboxMessage>>(emptyList()) }
    var inboxHasMore by remember { mutableStateOf(false) }
    var inboxCursor by remember { mutableStateOf<String?>(null) }
    var analytics by remember { mutableStateOf<AnalyticsSummary?>(null) }
    var instructions by remember { mutableStateOf("") }
    var automation by remember { mutableStateOf<AutomationSummary?>(null) }

    LaunchedEffect(api) {
        try {
            val available = api.ownerLoginAvailable()
            ownerLoginAvailable = available
            if (!available && authMode == "owner") authMode = "customer"
        } catch (_: Exception) {
            // Fail closed: show legacy owner login only after the server explicitly enables it.
        }
    }

    suspend fun refresh() = refreshMutex.withLock {
        loading = true
        error = null
        // Clear the previous account's private view before loading the
        // newly selected account. A failed request must not leave stale
        // inbox or analytics visible under the new account selection.
        status = null
        inbox = emptyList()
        inboxHasMore = false
        inboxCursor = null
        analytics = null
        instructions = ""
        automation = null
        accounts = emptyList()
        accountsLoaded = false
        try {
            status = api.status()
            accounts = api.availableAccounts()
            accountsLoaded = true

            // Do not trust a stale selected ID if the account was disconnected.
            val selectedAccountIsActive = status?.accountId?.let { selectedId ->
                accounts.any { it.id == selectedId }
            } == true
            if (status?.connected == true && !selectedAccountIsActive) {
                status = status?.copy(connected = false, username = null, accountId = null)
            }

            // A fresh native session has no browser selection. When exactly
            // one customer-owned account exists, selecting it is unambiguous.
            if (shouldAutoSelectSingleInstagramAccount(status?.connected == true, accounts)) {
                api.selectAccount(accounts.single().id)
                status = api.status()
            }

            if (status?.connected == true) {
                val firstPage = api.inbox()
                inbox = firstPage.messages
                inboxHasMore = firstPage.hasMore
                inboxCursor = firstPage.nextCursor
                analytics = api.analytics()
                instructions = api.instructions()
                automation = api.automation()
            } else {
                inbox = emptyList()
                inboxHasMore = false
                inboxCursor = null
                analytics = null
                automation = null
            }
        } catch (e: Exception) {
            error = e.message ?: "Could not load DM Pilot."
        } finally {
            loading = false
        }
    }

    if (!loggedIn) {
        LoginScreen(
            email = email,
            onEmail = { email = it },
            password = password,
            onPassword = { password = it },
            mode = authMode,
            showOwnerLogin = ownerLoginAvailable,
            onMode = { authMode = it; error = null; password = "" },
            loading = loading,
            error = error
        ) { submittedMode ->
            scope.launch {
                loading = true
                error = null
                try {
                    when (submittedMode) {
                        "register" -> {
                            val result = api.registerCustomer(email.trim(), password)
                            error = result.optString("message", "Check your email to verify your account.")
                        }
                        "reset" -> {
                            val result = api.requestPasswordReset(email.trim())
                            error = result.optString("message", "If the account exists, a password reset link will be sent.")
                        }
                        "resend" -> {
                            val result = api.resendVerificationEmail(email.trim())
                            error = result.optString("message", "If the account is awaiting verification, a new link will be sent.")
                        }
                        "owner" -> {
                            api.loginOwner(password)
                            loggedIn = true
                            refresh()
                        }
                        else -> {
                            api.loginCustomer(email.trim(), password)
                            loggedIn = true
                            refresh()
                        }
                    }
                    password = ""
                } catch (e: Exception) {
                    error = e.message ?: if (submittedMode == "register") "Registration failed." else "Login failed."
                } finally { loading = false }
            }
        }
    } else {
        Scaffold(containerColor = Ink, bottomBar = {
            NavigationBar(containerColor = Panel) {
                listOf("Home", "Inbox", "Analytics", "Settings").forEach { item ->
                    NavigationBarItem(selected = page == item, onClick = { page = item }, icon = {
                        Icon(when(item) { "Inbox" -> Icons.AutoMirrored.Filled.Chat; "Analytics" -> Icons.Default.Analytics; "Settings" -> Icons.Default.Settings; else -> Icons.Default.Home }, contentDescription = item)
                    }, label = { Text(item) })
                }
            }
        }) { padding ->
            Column(Modifier.fillMaxSize().background(Ink).padding(padding).padding(18.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column { Text("DM PILOT", color = Color.White, fontWeight = FontWeight.Black, letterSpacing = 2.sp); Text("INSTAGRAM AUTOMATION", color = Muted, fontSize = 10.sp) }
                    TextButton(onClick = { scope.launch { refresh() } }, enabled = !loading) { Text("Refresh") }
                }
                Spacer(Modifier.height(18.dp))
                error?.let { Text(it, color = Color(0xFFFF8B8B)) }
                if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
                when(page) {
                    "Inbox" -> InboxScreen(inbox, loading, inboxHasMore) {
                        val cursor = inboxCursor
                        if (cursor != null && !loading) scope.launch {
                            loading = true
                            error = null
                            try {
                                val older = api.inbox(cursor)
                                inbox = inbox + older.messages
                                inboxHasMore = older.hasMore
                                inboxCursor = older.nextCursor
                            } catch (e: Exception) {
                                error = e.message ?: "Could not load older messages."
                            } finally {
                                loading = false
                            }
                        }
                    }
                    "Analytics" -> AnalyticsScreen(analytics)
                    "Settings" -> SettingsScreen(instructions, { instructions = it }, automation, loading, {
                        scope.launch { loading = true; try { api.saveInstructions(instructions); refresh() } catch(e: Exception) { error = e.message } finally { loading = false } }
                    }, { enable ->
                        scope.launch { loading = true; try { if(enable) api.enableAutomation() else api.disableAutomation(); refresh() } catch(e: Exception) { error = e.message } finally { loading = false } }
                    }, {
                        scope.launch {
                            loading = true
                            try {
                                api.logout()
                            } catch(e: Exception) {
                                error = e.message ?: "Server sign-out could not be confirmed."
                            } finally {
                                // Clear the private workspace from the UI even
                                // when the server cannot be reached.
                                loggedIn = false
                                email = ""
                                password = ""
                                authMode = "customer"
                                status = null
                                inbox = emptyList()
                                inboxHasMore = false
                                inboxCursor = null
                                automation = null
                                analytics = null
                                instructions = ""
                                accounts = emptyList()
                                accountsLoaded = false
                                page = "Home"
                                loading = false
                            }
                        }
                    })
                    else -> HomeScreen(
                        status = status,
                        automation = automation,
                        inboxCount = inbox.size,
                        accounts = accounts,
                        accountsLoaded = accountsLoaded,
                        loading = loading,
                        onOpenWeb = {
                            context.startActivity(
                                Intent(Intent.ACTION_VIEW, Uri.parse(BuildConfig.API_BASE_URL))
                            )
                        }
                    ) { accountId ->
                        scope.launch {
                            loading = true
                            error = null
                            try {
                                api.selectAccount(accountId)
                                refresh()
                            } catch (e: Exception) {
                                error = e.message ?: "Could not select account."
                            } finally {
                                loading = false
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LoginScreen(
    email: String,
    onEmail: (String) -> Unit,
    password: String,
    onPassword: (String) -> Unit,
    mode: String,
    showOwnerLogin: Boolean,
    onMode: (String) -> Unit,
    loading: Boolean,
    error: String?,
    onSubmit: (String) -> Unit
) {
    val ownerMode = mode == "owner"
    val registerMode = mode == "register"
    val resetMode = mode == "reset"
    var passwordVisible by remember(mode) { mutableStateOf(false) }
    LaunchedEffect(password) { if (password.isEmpty()) passwordVisible = false }
    Column(
        Modifier.fillMaxSize().background(Ink).windowInsetsPadding(WindowInsets.safeDrawing).padding(26.dp),
        verticalArrangement = Arrangement.Center
    ) {
        Text("DM PILOT", color = Violet, fontWeight = FontWeight.Black, letterSpacing = 3.sp)
        Spacer(Modifier.height(10.dp))
        Text(if(ownerMode) "Owner access" else if(registerMode) "Create your workspace." else if(resetMode) "Reset your password." else "Your DMs. Under control.", color = Color.White, fontSize = 28.sp, fontWeight = FontWeight.Bold)
        Text(if(ownerMode) "Existing private installation login" else if(resetMode) "We'll email a one-time reset link." else "Private customer sign-in", color = Muted)
        Spacer(Modifier.height(24.dp))
        if (!ownerMode) {
            OutlinedTextField(
                value = email,
                onValueChange = onEmail,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Email address") },
                singleLine = true
            )
            Spacer(Modifier.height(10.dp))
        }
        if (!resetMode) OutlinedTextField(
            value = password,
            onValueChange = onPassword,
            modifier = Modifier.fillMaxWidth(),
            label = { Text(if(ownerMode) "Owner password" else "Password") },
            singleLine = true,
            visualTransformation = if (passwordVisible) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = {
                IconButton(onClick = { passwordVisible = !passwordVisible }) {
                    Icon(
                        imageVector = if (passwordVisible) Icons.Default.VisibilityOff else Icons.Default.Visibility,
                        contentDescription = if (passwordVisible) "Hide password" else "Show password",
                        tint = Muted
                    )
                }
            }
        )
        error?.let { Text(it, color = if ((registerMode && it.startsWith("If this email")) || (resetMode && it.startsWith("If the account")) || it.startsWith("If the account is awaiting verification")) Color(0xFF72D6A0) else Color(0xFFFF8B8B), modifier = Modifier.padding(top = 8.dp)) }
        Spacer(Modifier.height(14.dp))
        Button(
            onClick = { onSubmit(mode) },
            enabled = !loading && (if (resetMode) email.contains("@") else password.length >= 12 && (ownerMode || email.contains("@"))),
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(if(loading) "Please wait…" else if(ownerMode) "Unlock dashboard" else if(registerMode) "Create account" else if(resetMode) "Send reset link" else "Sign in")
        }
        if (!ownerMode) {
            if (!registerMode && !resetMode) {
                TextButton(onClick = { onMode("reset") }, modifier = Modifier.fillMaxWidth()) {
                    Text("Forgot password?")
                }
            }
            if (!registerMode && !resetMode) {
                TextButton(
                    onClick = { onSubmit("resend") },
                    enabled = !loading && email.contains("@"),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text("Resend verification email")
                }
            }
            TextButton(onClick = { onMode(if(registerMode || resetMode) "customer" else "register") }, modifier = Modifier.fillMaxWidth()) {
                Text(if(registerMode || resetMode) "Back to sign in" else "Create a customer account")
            }
        }
        if (showOwnerLogin) {
            TextButton(onClick = { onMode(if(ownerMode) "customer" else "owner") }, modifier = Modifier.fillMaxWidth()) {
                Text(if(ownerMode) "Back to customer sign-in" else "Existing installation owner? Use owner login")
            }
        }
        Text("Use your DM Pilot login. Never enter your Instagram password here.", color = Muted, fontSize = 12.sp, modifier = Modifier.padding(top = 12.dp))
    }
}

@Composable
private fun HomeScreen(
    status: DashboardStatus?,
    automation: AutomationSummary?,
    inboxCount: Int,
    accounts: List<InstagramAccountOption>,
    accountsLoaded: Boolean,
    loading: Boolean,
    onOpenWeb: () -> Unit,
    onSelect: (String) -> Unit
) {
    Text("Overview", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
    Spacer(Modifier.height(12.dp))
    val instagramLabel = status?.username ?: when {
        loading && status == null -> "Checking…"
        status?.connected == true -> "Connected"
        status == null || !accountsLoaded -> "Unavailable"
        else -> "Not connected"
    }
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        StatCard("Instagram", instagramLabel, Modifier.weight(1f))
        StatCard("Inbox", inboxCount.toString(), Modifier.weight(1f))
    }
    StatCard("Automation", if(automation?.enabled == true) "Enabled" else "OFF", Modifier.fillMaxWidth())
    PanelCard {
        Text("Connection", color = Color.White, fontWeight = FontWeight.SemiBold)
        Text(
            when {
                loading && status == null -> "Checking Instagram connection…"
                status == null -> "Connection status is unavailable. Check your connection and tap Refresh."
                status?.connected == true -> "Instagram account connected"
                !accountsLoaded -> "Connected accounts could not be loaded. Check your connection and tap Refresh."
                accounts.isNotEmpty() -> "Choose an Instagram account for this app session."
                else -> "No Instagram account is connected to this workspace."
            },
            color = Muted
        )
        if(accounts.isNotEmpty() && (status?.connected != true || accounts.size > 1)) {
            Text(if(status?.connected == true) "Switch Instagram account" else "Available Instagram accounts", color = Color.White, fontWeight = FontWeight.Medium)
            accounts.forEach { account ->
                OutlinedButton(onClick = { onSelect(account.id) }, enabled = !loading && account.id != status?.accountId, modifier = Modifier.fillMaxWidth()) {
                    val label = account.username?.let { "@$it" } ?: "Connected account"
                    Text(if(account.id == status?.accountId) "$label · Selected" else label)
                }
            }
        }
        if (shouldOfferInstagramBrowserHandoff(status, accounts, accountsLoaded, loading)) {
            Text("The browser uses a separate session. Sign in there with this same DM Pilot email and password, connect your Instagram account, then return here and tap Refresh.", color = Muted, fontSize = 12.sp)
            OutlinedButton(onClick = onOpenWeb, modifier = Modifier.fillMaxWidth()) {
                Text("Open secure web dashboard")
            }
        }
    }
    PanelCard { Text("Safety status", color = Color.White, fontWeight = FontWeight.SemiBold); Text(automation?.summary ?: if (loading) "Checking readiness…" else "Readiness information is unavailable.", color = Muted) }
}

@Composable
private fun InboxScreen(
    messages: List<InboxMessage>,
    loading: Boolean,
    hasMore: Boolean,
    onLoadOlder: () -> Unit
) {
    Text("Inbox", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
    Spacer(Modifier.height(12.dp))
    if(messages.isEmpty()) Text("No messages loaded yet.", color = Muted)
    LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(messages, key = { it.id }) { message -> PanelCard {
            Text(message.sender, color = Violet, fontWeight = FontWeight.SemiBold)
            Text(message.text, color = Color.White)
            Text(message.time, color = Muted, fontSize = 11.sp)
        } }
        if (hasMore) {
            item {
                OutlinedButton(
                    onClick = onLoadOlder,
                    enabled = !loading,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(if (loading) "Loading…" else "Load older messages")
                }
            }
        }
    }
}

@Composable
private fun AnalyticsScreen(data: AnalyticsSummary?) {
    Text("Analytics", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
    Spacer(Modifier.height(12.dp))
    StatCard("Messages received", data?.received?.toString() ?: "—", Modifier.fillMaxWidth())
    StatCard("Replies confirmed", data?.replied?.toString() ?: "—", Modifier.fillMaxWidth())
}

@Composable
private fun SettingsScreen(value: String, onValue: (String) -> Unit, automation: AutomationSummary?, loading: Boolean, onSave: () -> Unit, onAutomationChange: (Boolean) -> Unit, onLogout: () -> Unit) {
    var confirmEnable by remember { mutableStateOf(false) }
    Text("AI Settings", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
    Text("Your reply instructions", color = Muted)
    Spacer(Modifier.height(8.dp))
    OutlinedTextField(value, onValue, Modifier.fillMaxWidth().heightIn(min = 170.dp), minLines = 5, maxLines = 10)
    Button(onClick = onSave, modifier = Modifier.fillMaxWidth(), enabled = !loading && value.isNotBlank()) { Text("Save instructions") }
    Spacer(Modifier.height(18.dp))
    PanelCard {
        Text("Automation readiness", color = Color.White, fontWeight = FontWeight.SemiBold)
        Text(automation?.summary ?: "Not available", color = Muted)
        automation?.checks?.forEach { check -> Text((if(check.ready) "✓ " else "• ") + check.label, color = if(check.ready) Color(0xFF72D6A0) else Muted, fontSize = 12.sp) }
        Text("Automation is protected by the server-side readiness checks.", color = Muted, fontSize = 11.sp)
        if(automation?.enabled == true) {
            OutlinedButton(onClick = { onAutomationChange(false) }, enabled = !loading, modifier = Modifier.fillMaxWidth()) { Text("Pause automatic replies") }
        } else {
            Button(onClick = { confirmEnable = true }, enabled = !loading && automation?.canEnable == true, modifier = Modifier.fillMaxWidth()) { Text("Enable Automation") }
        }
    }
    if(confirmEnable) {
        AlertDialog(
            onDismissRequest = { confirmEnable = false },
            title = { Text("Enable automatic replies?") },
            text = { Text("DM Pilot will automatically reply to eligible incoming Instagram DMs using your saved AI instructions. You can pause it at any time.") },
            confirmButton = { TextButton(onClick = { confirmEnable = false; onAutomationChange(true) }) { Text("Enable") } },
            dismissButton = { TextButton(onClick = { confirmEnable = false }) { Text("Cancel") } }
        )
    }
    Spacer(Modifier.height(18.dp))
    OutlinedButton(onClick = onLogout, enabled = !loading, modifier = Modifier.fillMaxWidth()) { Text("Sign out") }
}

@Composable
private fun StatCard(label: String, value: String, modifier: Modifier = Modifier) {
    PanelCard(modifier) { Text(label, color = Muted, fontSize = 12.sp); Text(value, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 19.sp) }
}

@Composable
private fun PanelCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth().padding(bottom = 10.dp).background(Panel, RoundedCornerShape(18.dp)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(7.dp), content = content)
}
