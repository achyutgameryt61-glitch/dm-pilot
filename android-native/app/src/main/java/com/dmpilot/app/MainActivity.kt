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
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private val Ink = Color(0xFF090B12)
private val Panel = Color(0xFF111522)
private val PanelRaised = Color(0xFF19182A)
private val Violet = Color(0xFF9A83FF)
private val VioletBright = Color(0xFFC2B5FF)
private val Edge = Color(0xFF302A4B)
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
    var analytics by remember { mutableStateOf<AnalyticsSummary?>(null) }
    var instructions by remember { mutableStateOf("") }
    var automation by remember { mutableStateOf<AutomationSummary?>(null) }

    fun refresh() {
        scope.launch {
            loading = true
            error = null
            try {
                status = api.status()
                accounts = api.availableAccounts()
                if (status?.connected == true) {
                    inbox = api.inbox()
                    analytics = api.analytics()
                    instructions = api.instructions()
                    automation = api.automation()
                }
            } catch (e: Exception) { error = e.message ?: "Could not load DM Pilot." }
            finally { loading = false }
        }
    }

    if (!loggedIn) {
        LoginScreen(password, { password = it }, loading, error) {
            scope.launch {
                loading = true
                error = null
                try { api.login(password); loggedIn = true; refresh() }
                catch (e: Exception) { error = e.message ?: "Login failed." }
                finally { loading = false }
            }
        }
    } else {
        Scaffold(containerColor = Ink, bottomBar = {
            NavigationBar(containerColor = Color(0xFF10111B), tonalElevation = 0.dp) {
                listOf("Home", "Inbox", "Analytics", "Settings").forEach { item ->
                    NavigationBarItem(selected = page == item, onClick = { page = item }, icon = {
                        Icon(when(item) { "Inbox" -> Icons.AutoMirrored.Filled.Chat; "Analytics" -> Icons.Default.Analytics; "Settings" -> Icons.Default.Settings; else -> Icons.Default.Home }, contentDescription = item)
                    }, label = { Text(item) }, colors = NavigationBarItemDefaults.colors(selectedIconColor = VioletBright, selectedTextColor = VioletBright, indicatorColor = Color(0xFF30264F), unselectedIconColor = Muted, unselectedTextColor = Muted))
                }
            }
        }) { padding ->
            Column(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0xFF171326), Ink, Color(0xFF080A10)))).padding(padding).padding(horizontal = 18.dp, vertical = 16.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(11.dp)) {
                        Box(Modifier.size(42.dp).background(Brush.linearGradient(listOf(Violet, Color(0xFF4B2A91))), RoundedCornerShape(14.dp)), contentAlignment = Alignment.Center) { Text("DP", color = Color.White, fontWeight = FontWeight.Black, letterSpacing = 1.sp) }
                        Column { Text("DM PILOT", color = Color.White, fontWeight = FontWeight.Black, letterSpacing = 2.sp); Text("YOUR DM COMMAND CENTER", color = Muted, fontSize = 9.sp, letterSpacing = 1.sp) }
                    }
                    TextButton(onClick = { refresh() }) { Text("↻  Refresh", color = VioletBright) }
                }
                Spacer(Modifier.height(18.dp))
                error?.let { Text(it, color = Color(0xFFFF8B8B)) }
                if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
                when(page) {
                    "Inbox" -> InboxScreen(inbox)
                    "Analytics" -> AnalyticsScreen(analytics)
                    "Settings" -> SettingsScreen(instructions, { instructions = it }, automation, loading, {
                        scope.launch { loading = true; try { api.saveInstructions(instructions); refresh() } catch(e: Exception) { error = e.message } finally { loading = false } }
                    }, { enable ->
                        scope.launch { loading = true; try { if(enable) api.enableAutomation() else api.disableAutomation(); refresh() } catch(e: Exception) { error = e.message } finally { loading = false } }
                    }, {
                        scope.launch { loading = true; try { api.logout(); loggedIn = false; password = ""; status = null; inbox = emptyList(); automation = null; analytics = null; accounts = emptyList() } catch(e: Exception) { error = e.message } finally { loading = false } }
                    })
                    else -> HomeScreen(status, automation, inbox.size, accounts, onConnect = {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(api.dashboardUrl())))
                    }) { accountId ->
                        scope.launch { loading = true; try { api.selectAccount(accountId); refresh() } catch(e: Exception) { error = e.message } finally { loading = false } }
                    }
                }
            }
        }
    }
}

@Composable
private fun LoginScreen(password: String, onPassword: (String) -> Unit, loading: Boolean, error: String?, onLogin: () -> Unit) {
    Column(Modifier.fillMaxSize().background(Brush.radialGradient(listOf(Color(0xFF30204E), Color(0xFF151124), Ink), radius = 1100f)).windowInsetsPadding(WindowInsets.safeDrawing).padding(26.dp), verticalArrangement = Arrangement.Center) {
        Box(Modifier.size(58.dp).background(Brush.linearGradient(listOf(Violet, Color(0xFF4B2A91))), RoundedCornerShape(19.dp)), contentAlignment = Alignment.Center) { Text("DP", color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Black) }
        Spacer(Modifier.height(20.dp))
        Text("DM PILOT", color = VioletBright, fontWeight = FontWeight.Black, letterSpacing = 3.sp)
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
private fun HomeScreen(status: DashboardStatus?, automation: AutomationSummary?, inboxCount: Int, accounts: List<InstagramAccountOption>, onConnect: () -> Unit, onSelect: (String) -> Unit) {
    Column(Modifier.fillMaxWidth().background(Brush.linearGradient(listOf(Color(0xFF30204E), Color(0xFF17182A), Color(0xFF111522))), RoundedCornerShape(24.dp)).padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("COMMAND CENTER  /  OVERVIEW", color = VioletBright, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.7.sp)
        Text("Your DMs.\nUnder control.", color = Color.White, fontSize = 27.sp, lineHeight = 32.sp, fontWeight = FontWeight.ExtraBold)
        Text("A clear view of your Instagram activity and automation.", color = Color(0xFFB6B1C8), fontSize = 12.sp)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Box(Modifier.size(7.dp).background(if (automation?.enabled == true) Color(0xFF62D6A0) else Color(0xFFFFB86B), RoundedCornerShape(50)))
            Text(if (automation?.enabled == true) "AUTOMATION ACTIVE" else "AUTOMATION PAUSED", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.sp)
        }
    }
    Spacer(Modifier.height(18.dp))
    Text("Overview", color = Color.White, fontSize = 21.sp, fontWeight = FontWeight.Bold)
    Spacer(Modifier.height(10.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        StatCard("Instagram", status?.username ?: "Not connected", Modifier.weight(1f))
        StatCard("Inbox", inboxCount.toString(), Modifier.weight(1f))
    }
    StatCard("Automation", if(automation?.enabled == true) "Enabled" else "OFF", Modifier.fillMaxWidth())
    PanelCard {
        Text("Connection", color = Color.White, fontWeight = FontWeight.SemiBold)
        Text(if(status?.connected == true) "Instagram account connected" else "No account selected in this app session.", color = Muted)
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
            Text("Connect your own Instagram professional account. DM Pilot will open your installation's secure dashboard for Meta authorization.", color = Muted, fontSize = 12.sp)
            Button(onClick = onConnect, modifier = Modifier.fillMaxWidth()) { Text("Connect Instagram") }
        }
    }
    PanelCard { Text("Safety status", color = Color.White, fontWeight = FontWeight.SemiBold); Text(automation?.summary ?: "Readiness information is unavailable.", color = Muted) }
}

@Composable
private fun InboxScreen(messages: List<InboxMessage>) {
    Text("Inbox", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
    Spacer(Modifier.height(12.dp))
    if(messages.isEmpty()) Text("No messages loaded yet.", color = Muted)
    LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(messages) { message -> PanelCard {
            Text(message.sender, color = Violet, fontWeight = FontWeight.SemiBold)
            Text(message.text, color = Color.White)
            Text(message.time, color = Muted, fontSize = 11.sp)
        } }
    }
}

@Composable
private fun AnalyticsScreen(data: AnalyticsSummary?) {
    val received = data?.received?.coerceAtLeast(0) ?: 0
    val replied = data?.replied?.coerceAtLeast(0) ?: 0
    val total = maxOf(received, replied, 1)
    val replyRate = if (received > 0) ((replied.toFloat() / received.toFloat()) * 100f).coerceIn(0f, 100f) else 0f
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text("PERFORMANCE OVERVIEW", color = VioletBright, fontSize = 9.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.8.sp)
                Text("Analytics", color = Color.White, fontSize = 27.sp, fontWeight = FontWeight.ExtraBold)
                Text("A snapshot of your DM activity", color = Muted, fontSize = 12.sp)
            }
            Box(Modifier.size(46.dp).background(Brush.linearGradient(listOf(Color(0xFF493477), Color(0xFF211B36))), RoundedCornerShape(16.dp)), contentAlignment = Alignment.Center) {
                Icon(Icons.Default.Analytics, contentDescription = null, tint = VioletBright, modifier = Modifier.size(24.dp))
            }
        }
        PanelCard {
            Text("REPLY PERFORMANCE", color = VioletBright, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.5.sp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.Bottom) {
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(if (data == null) "—" else "%.1f%%".format(java.util.Locale.US, replyRate), color = Color.White, fontSize = 34.sp, fontWeight = FontWeight.ExtraBold)
                    Text("Replies / messages received", color = Muted, fontSize = 11.sp)
                }
                Box(Modifier.background(Color(0xFF242039), RoundedCornerShape(12.dp)).padding(horizontal = 10.dp, vertical = 7.dp)) {
                    Text(if (data == null) "Waiting for data" else if (received == 0) "No messages yet" else "Reply ratio", color = VioletBright, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            Spacer(Modifier.height(5.dp))
            Box(Modifier.fillMaxWidth().height(10.dp).background(Color(0xFF29263A), RoundedCornerShape(20.dp))) {
                Box(Modifier.fillMaxWidth(if (data == null) 0f else replyRate / 100f).fillMaxHeight().background(Brush.horizontalGradient(listOf(Violet, Color(0xFFC5A8FF))), RoundedCornerShape(20.dp)))
            }
            Text("Based on the totals currently reported by DM Pilot.", color = Muted, fontSize = 10.sp)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            AnalyticsMetric("MESSAGES", if (data == null) "—" else received.toString(), "Received", VioletBright, Modifier.weight(1f))
            AnalyticsMetric("REPLIES", if (data == null) "—" else replied.toString(), "Confirmed", Color(0xFF72D6A0), Modifier.weight(1f))
        }
        PanelCard {
            Text("ACTIVITY COMPARISON", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp, letterSpacing = 0.5.sp)
            Text("Received messages vs confirmed replies", color = Muted, fontSize = 11.sp)
            Spacer(Modifier.height(8.dp))
            AnalyticsBar("Messages received", received, total, VioletBright)
            AnalyticsBar("Replies confirmed", replied, total, Color(0xFF72D6A0))
            Text("Bars use the same scale so the two totals are easy to compare.", color = Muted, fontSize = 10.sp)
        }
        PanelCard {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                Box(Modifier.size(8.dp).background(if (data == null) Muted else Color(0xFF72D6A0), RoundedCornerShape(50)))
                Text("DATA STATUS", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold, letterSpacing = 0.8.sp)
            }
            Text(if (data == null) "Analytics could not be loaded. Pull Refresh to try again." else "Live totals loaded from your connected DM Pilot account.", color = Muted, fontSize = 11.sp)
        }
    }
}

@Composable
private fun AnalyticsMetric(title: String, value: String, subtitle: String, accent: Color, modifier: Modifier = Modifier) {
    PanelCard(modifier) {
        Box(Modifier.size(7.dp).background(accent, RoundedCornerShape(50)))
        Text(title, color = Muted, fontSize = 9.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.sp)
        Text(value, color = Color.White, fontSize = 25.sp, fontWeight = FontWeight.ExtraBold)
        Text(subtitle, color = Muted, fontSize = 10.sp)
    }
}

@Composable
private fun AnalyticsBar(label: String, value: Int, maximum: Int, accent: Color) {
    Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(label, color = Color(0xFFD9D7E3), fontSize = 11.sp)
            Text(value.toString(), color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        }
        Box(Modifier.fillMaxWidth().height(12.dp).background(Color(0xFF29263A), RoundedCornerShape(20.dp))) {
            Box(Modifier.fillMaxWidth((value.toFloat() / maximum.toFloat()).coerceIn(0f, 1f)).fillMaxHeight().background(Brush.horizontalGradient(listOf(accent.copy(alpha = 0.65f), accent)), RoundedCornerShape(20.dp)))
        }
    }
}

@Composable
private fun SettingsScreen(value: String, onValue: (String) -> Unit, automation: AutomationSummary?, loading: Boolean, onSave: () -> Unit, onAutomationChange: (Boolean) -> Unit, onLogout: () -> Unit) {
    var confirmEnable by remember { mutableStateOf(false) }
    Text("AI Settings", color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold)
    Text("Your reply instructions", color = Muted)
    Spacer(Modifier.height(8.dp))
    OutlinedTextField(value, onValue, Modifier.fillMaxWidth().heightIn(min = 170.dp), minLines = 5, maxLines = 10)
    Button(onClick = onSave, modifier = Modifier.fillMaxWidth(), enabled = value.isNotBlank()) { Text("Save instructions") }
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
    Column(modifier.fillMaxWidth().padding(bottom = 11.dp).background(Brush.verticalGradient(listOf(PanelRaised, Panel)), RoundedCornerShape(19.dp)).then(Modifier).padding(1.dp).background(Edge.copy(alpha = 0.65f), RoundedCornerShape(19.dp)).padding(1.dp).background(Brush.verticalGradient(listOf(PanelRaised, Panel)), RoundedCornerShape(18.dp)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp), content = content)
}
