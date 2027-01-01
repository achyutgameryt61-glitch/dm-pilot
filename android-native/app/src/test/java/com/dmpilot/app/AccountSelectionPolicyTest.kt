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
