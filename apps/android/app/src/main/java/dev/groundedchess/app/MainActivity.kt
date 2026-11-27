package dev.groundedchess.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Extension
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import dev.groundedchess.app.theme.GroundedChessTheme
import dev.groundedchess.app.theme.GroundedPalette
import dev.groundedchess.app.ui.DrillsScreen
import dev.groundedchess.app.ui.GamesScreen
import dev.groundedchess.app.ui.HybridAiScreen
import dev.groundedchess.app.ui.MainViewModel
import dev.groundedchess.app.ui.StatusPill

private data class NavDestination(
    val label: String,
    val icon: ImageVector
)

private val NAV_DESTINATIONS = listOf(
    NavDestination("Drills", Icons.Filled.Extension),
    NavDestination("Games", Icons.Filled.History),
    NavDestination("Hybrid AI", Icons.Filled.Memory)
)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            GroundedChessTheme {
                GroundedChessApp()
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GroundedChessApp(viewModel: MainViewModel = viewModel()) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    var selectedTab by rememberSaveable { mutableIntStateOf(0) }

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        containerColor = GroundedPalette.Paper,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = "Grounded Chess",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = GroundedPalette.Ink
                    )
                },
                actions = {
                    StatusPill(
                        label = if (state.firebaseStatus.configured) "Hybrid Live" else "Demo Mode",
                        containerColor = if (state.firebaseStatus.configured) {
                            GroundedPalette.OnDeviceContainer
                        } else {
                            GroundedPalette.AccentContainer
                        },
                        contentColor = if (state.firebaseStatus.configured) {
                            GroundedPalette.OnDeviceGreen
                        } else {
                            GroundedPalette.Accent
                        },
                        modifier = Modifier.padding(end = 12.dp)
                    )
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = GroundedPalette.Paper,
                    titleContentColor = GroundedPalette.Ink
                )
            )
        },
        bottomBar = {
            NavigationBar(
                containerColor = GroundedPalette.Surface,
                tonalElevation = 0.dp
            ) {
                NAV_DESTINATIONS.forEachIndexed { index, dest ->
                    NavigationBarItem(
                        selected = selectedTab == index,
                        onClick = { selectedTab = index },
                        icon = {
                            Icon(
                                imageVector = dest.icon,
                                contentDescription = dest.label
                            )
                        },
                        label = {
                            Text(
                                text = dest.label,
                                style = MaterialTheme.typography.labelMedium
                            )
                        },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = GroundedPalette.OnDeviceGreen,
                            selectedTextColor = GroundedPalette.OnDeviceGreen,
                            indicatorColor = GroundedPalette.OnDeviceContainer,
                            unselectedIconColor = GroundedPalette.InkSecondary,
                            unselectedTextColor = GroundedPalette.InkSecondary
                        )
                    )
                }
            }
        }
    ) { innerPadding ->
        val contentModifier = Modifier.padding(innerPadding)
        when (selectedTab) {
            0 -> DrillsScreen(
                state = state,
                onSquareTap = viewModel::onSquareTap,
                onHintClick = viewModel::requestNextHint,
                onAskCoachClick = viewModel::askDrillCoach,
                onResetClick = viewModel::resetCurrentDrill,
                onFlipClick = viewModel::toggleBoardFlip,
                onPrevClick = viewModel::previousExercise,
                onNextClick = viewModel::nextExercise,
                modifier = contentModifier
            )
            1 -> GamesScreen(
                state = state,
                onRequestStudyPlan = viewModel::requestDeepStudyPlan,
                modifier = contentModifier
            )
            else -> HybridAiScreen(
                state = state,
                onSelectInferenceMode = viewModel::setInferenceMode,
                onWarmUpDownloadClick = viewModel::warmUpOrDownloadGeminiNano,
                onRefreshStatusClick = viewModel::refreshOnDeviceStatus,
                onFetchRemoteConfigClick = viewModel::refreshRemoteConfig,
                modifier = contentModifier
            )
        }
    }
}
