package com.dmpilot.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountSelectionPolicyTest {
    @Test
    fun autoSelectsTheOnlyCustomerAccountWhenNoneIsSelected() {
        val accounts = listOf(InstagramAccountOption("ig-1", "example"))
        assertTrue(shouldAutoSelectSingleInstagramAccount(false, accounts))
    }

    @Test
    fun doesNotOverrideAnExistingSelection() {
        val accounts = listOf(InstagramAccountOption("ig-1", "example"))
        assertFalse(shouldAutoSelectSingleInstagramAccount(true, accounts))
    }

    @Test
    fun offersBrowserHandoffOnlyAfterAConfirmedEmptyAccountLoad() {
        val disconnected = DashboardStatus(connected = false, username = null, accountId = null)
        val connected = DashboardStatus(connected = true, username = "example", accountId = "ig-1")
        assertTrue(shouldOfferInstagramBrowserHandoff(disconnected, emptyList(), accountsLoaded = true, isLoading = false))
        assertFalse(shouldOfferInstagramBrowserHandoff(null, emptyList(), accountsLoaded = false, isLoading = false))
        assertFalse(shouldOfferInstagramBrowserHandoff(disconnected, emptyList(), accountsLoaded = false, isLoading = false))
        assertFalse(shouldOfferInstagramBrowserHandoff(disconnected, emptyList(), accountsLoaded = true, isLoading = true))
        assertFalse(shouldOfferInstagramBrowserHandoff(connected, emptyList(), accountsLoaded = true, isLoading = false))
        assertFalse(shouldOfferInstagramBrowserHandoff(disconnected, listOf(InstagramAccountOption("ig-1", "example")), accountsLoaded = true, isLoading = false))
    }

    @Test
    fun doesNotGuessWhenNoOrMultipleAccountsExist() {
        assertFalse(shouldAutoSelectSingleInstagramAccount(false, emptyList()))
        assertFalse(
            shouldAutoSelectSingleInstagramAccount(
                false,
                listOf(
                    InstagramAccountOption("ig-1", "first"),
                    InstagramAccountOption("ig-2", "second")
                )
            )
        )
    }
}
