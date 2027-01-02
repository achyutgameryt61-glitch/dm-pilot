package com.dmpilot.app

internal fun shouldAutoSelectSingleInstagramAccount(
    isConnected: Boolean,
    accounts: List<InstagramAccountOption>
): Boolean = !isConnected && accounts.size == 1
