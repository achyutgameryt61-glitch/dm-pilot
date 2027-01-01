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
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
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
    var password by remember { mutableStateOf("") }
    var loggedIn by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var page by remember { mutableStateOf("Home") }
    var status by remember { mutableStateOf<DashboardStatus?>(null) }
    var accounts by remember { mutableStateOf<List<InstagramAccountOption>>(emptyList()) }
    var inbox by remember { mutableStateOf<List<InboxMessage>>(emptyList()) }
    var inboxHasMore by remember { mutableStateOf(false) }
    var inboxCursor by remember { mutableStateOf<String?>(null) }
    var analytics by remember { mutableStateOf<AnalyticsSummary?>(null) }
    var instructions by remember { mutableStateOf("") }
    var automation by remember { mutableStateOf<AutomationSummary?>(null) }
    val refreshMutex = remember { Mutex() }

    suspend fun refreshData() = refreshMutex.withLock {
        loading = true
        error = null
        try {
            status = api.status()
            accounts = api.availableAccounts()
            // A session can outlive an Instagram account being disconnected.
            // Do not trust a stale selected ID unless it is still active.
            val selectedAccountIsActive = status?.accountId?.let { selectedId ->
                accounts.any { it.id == selectedId }
            } == true
            if (status?.connected == true && !selectedAccountIsActive) {
                status = status?.copy(connected = false, username = null, accountId = null)
            }
            // A fresh native owner session does not inherit the browser's
            // Instagram selection. Select the only active account automatically.
            if (status?.connected != true && accounts.size == 1) {
                api.selectAccount(accounts.single().id)
                status = api.status()
            }
            if (status?.connected == true) {
                val inboxPage = api.inbox()
                inbox = inboxPage.messages
                inboxHasMore = inboxPage.hasMore
                inboxCursor = inboxPage.nextCursor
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

    fun refresh() {
        scope.launch { refreshData() }
    }

    if (!loggedIn) {
        LoginScreen(password, { password = it }, loading, error) {
            scope.launch {
                loading = true
                error = null
                try { api.login(password); loggedIn = true; refreshData() }
                catch (e: Exception) { error = e.message ?: "Login failed." }
                finally { loading = false }
            }
        }
    } else {
        Scaffold(containerColor = Ink, bottomBar = {
            NavigationBar(containerColor = Panel) {
                listOf("Home", "Inbox", "Analytics", "Settings").forEach { item ->
                    NavigationBarItem(selected = page == item, onClick = { page = item; refresh() }, icon = {
                        Icon(when(item) { "Inbox" -> Icons.AutoMirrored.Filled.Chat; "Analytics" -> Icons.Default.Analytics; "Settings" -> Icons.Default.Settings; else -> Icons.Default.Home }, contentDescription = item)
                    }, label = { Text(item) })
                }
            }
        }) { padding ->
            Column(Modifier.fillMaxSize().background(Ink).padding(padding).padding(18.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column { Text("DM PILOT", color = Color.White, fontWeight = FontWeight.Black, letterSpacing = 2.sp); Text("INSTAGRAM AUTOMATION", color = Muted, fontSize = 10.sp) }
                    TextButton(onClick = { refresh() }, enabled = !loading) { Text("Refresh") }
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
                            } catch (e: Exception) { error = e.message ?: "Could not load older messages." }
                            finally { loading = false }
                        }
                    }
                    "Analytics" -> AnalyticsScreen(analytics)
                    "Settings" -> SettingsScreen(instructions, { instructions = it }, automation, loading, {
                        scope.launch { loading = true; error = null; try { api.saveInstructions(instructions); refreshData() } catch(e: Exception) { error = e.message ?: "Could not save instructions."; loading = false } }
                    }, { enable ->
                        scope.launch { loading = true; error = null; try { if(enable) api.enableAutomation() else api.disableAutomation(); refreshData() } catch(e: Exception) { error = e.message ?: "Could not update automation."; loading = false } }
                    }, {
                        scope.launch { loading = true; try { api.logout(); loggedIn = false; password = ""; status = null; inbox = emptyList(); automation = null; analytics = null; accounts = emptyList() } catch(e: Exception) { error = e.message } finally { loading = false } }
                    })
                    else -> HomeScreen(status, automation, inbox.size, accounts, loading, onOpenWeb = {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(BuildConfig.API_BASE_URL)))
                    }) { accountId ->
                        scope.launch { loading = true; error = null; try { api.selectAccount(accountId); refreshData() } catch(e: Exception) { error = e.message ?: "Could not select account."; loading = false } }
                    }
                }
            }
        }
    }
}

@Composable
private fun LoginScreen(password: String, onPassword: (String) -> Unit, loading: Boolean, error: String?, onLogin: () -> Unit) {
    Column(Modifier.fillMaxSize().background(Ink).windowInsetsPadding(WindowInsets.safeDrawing).padding(26.dp), verticalArrangement = Arrangement.Center) {
        Text("DM PILOT", color = Violet, fontWeight = FontWeight.Black, letterSpacing = 3.sp)
        Spacer(Modifier.height(10.dp))
        Text("Your DMs. Under control.", color = Color.White, fontSize = 28.sp, fontWeight = FontWeight.Bold)
        Text("Secure owner sign-in", color = Muted)
        Spacer(Modifier.height(28.dp))
        OutlinedTextField(password, onPassword, Modifier.fillMaxWidth(), label = { Text("Owner password") }, singleLine = true, visualTransformation = PasswordVisualTransformation())
        error?.let { Text(it, color = Color(0xFFFF8B8B), modifier = Modifier.padding(top = 8.dp)) }
        Spacer(Modifier.height(14.dp))
        Button(onClick = onLogin, enabled = password.length >= 12 && !loading, modifier = Modifier.fillMaxWidth()) { Text(if(loading) "Signing in…" else "Sign in") }
        Text("Use your DM Pilot owner password. Never enter your Instagram password here.", color = Muted, fontSize = 12.sp, modifier = Modifier.padding(top = 18.dp))
    }
}

@Composable
private fun HomeScreen(status: DashboardStatus?, automation: AutomationSummary?, inboxCount: Int, accounts: List<InstagramAccountOption>, loading: Boolean, onOpenWeb: () -> Unit, onSelect: (String) -> Unit) {
    Text("Overview", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
    Spacer(Modifier.height(12.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        StatCard("Instagram", status?.username ?: if(loading) "Checking…" else "Not connected", Modifier.weight(1f))
        StatCard("Inbox", inboxCount.toString(), Modifier.weight(1f))
    }
    StatCard("Automation", if(automation?.enabled == true) "Enabled" else "OFF", Modifier.fillMaxWidth())
    PanelCard {
        Text("Connection", color = Color.White, fontWeight = FontWeight.SemiBold)
        Text(when { status?.connected == true -> "Instagram account connected"; loading && status == null -> "Checking Instagram connection…"; accounts.isNotEmpty() -> "Choose an Instagram account for this app session."; else -> "No Instagram account is connected to this installation." }, color = Muted)
        if(accounts.isNotEmpty() && (status?.connected != true || accounts.size > 1)) {
            Text(if(status?.connected == true) "Switch Instagram account" else "Available Instagram accounts", color = Color.White, fontWeight = FontWeight.Medium)
            accounts.forEach { account ->
                OutlinedButton(onClick = { onSelect(account.id) }, enabled = account.id != status?.accountId, modifier = Modifier.fillMaxWidth()) {
                    val label = account.username?.let { "@$it" } ?: "Connected account"
                    Text(if(account.id == status?.accountId) "$label · Selected" else label)
                }
            }
        }
        if(accounts.isEmpty()) {
            Text("Connect Instagram from the secure web dashboard, then return here and refresh.", color = Muted, fontSize = 12.sp)
            OutlinedButton(onClick = onOpenWeb, modifier = Modifier.fillMaxWidth()) { Text("Open secure web dashboard") }
        }
    }
    PanelCard { Text("Safety status", color = Color.White, fontWeight = FontWeight.SemiBold); Text(automation?.summary ?: if(loading) "Checking readiness…" else "Readiness information is unavailable.", color = Muted) }
}

@Composable
private fun InboxScreen(messages: List<InboxMessage>, loading: Boolean, hasMore: Boolean, onLoadOlder: () -> Unit) {
    Text("Inbox", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
    Spacer(Modifier.height(12.dp))
    if(messages.isEmpty()) Text("No messages loaded yet.", color = Muted)
    LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(messages, key = { it.id }) { message -> PanelCard {
            Text(message.sender, color = Violet, fontWeight = FontWeight.SemiBold)
            Text(message.text, color = Color.White)
            Text(message.time, color = Muted, fontSize = 11.sp)
        } }
        if (hasMore) item {
            OutlinedButton(onClick = onLoadOlder, enabled = !loading, modifier = Modifier.fillMaxWidth()) {
                Text(if (loading) "Loading…" else "Load older messages")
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
    Button(onClick = onSave, modifier = Modifier.fillMaxWidth(), enabled = value.isNotBlank() && !loading) { Text("Save instructions") }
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
