package com.dmpilot.app

internal fun shouldAutoSelectSingleInstagramAccount(
    isConnected: Boolean,
    accounts: List<InstagramAccountOption>
): Boolean = !isConnected && accounts.size == 1

internal fun shouldOfferInstagramBrowserHandoff(
    status: DashboardStatus?,
    accounts: List<InstagramAccountOption>,
    accountsLoaded: Boolean,
    isLoading: Boolean
): Boolean = accountsLoaded && status?.connected == false && accounts.isEmpty() && !isLoading
