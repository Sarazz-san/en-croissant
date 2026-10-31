use vampirc_uci::UciOptionConfig;

use super::{EngineOption, GoMode};

pub const MIN_STRENGTH_ELO: u16 = 400;
pub const MAX_STRENGTH_ELO: u16 = 3200;
pub const DEFAULT_STRENGTH_ELO: u16 = MAX_STRENGTH_ELO;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SearchLimits {
    pub depth: u32,
    pub nodes: u32,
    pub time_ms: u32,
}

pub fn cap_go_mode(
    go_mode: GoMode,
    limits: SearchLimits,
    remaining_time_ms: Option<u64>,
) -> GoMode {
    if let Some(remaining_time_ms) = remaining_time_ms {
        let safe_remaining = remaining_time_ms.saturating_sub(100).max(1);
        return GoMode::Time(
            limits
                .time_ms
                .min(safe_remaining.min(u64::from(u32::MAX)) as u32),
        );
    }

    match go_mode {
        GoMode::Depth(depth) => GoMode::Depth(depth.min(limits.depth)),
        GoMode::Nodes(nodes) => GoMode::Nodes(nodes.min(limits.nodes)),
        GoMode::Time(time_ms) => GoMode::Time(time_ms.min(limits.time_ms)),
        GoMode::PlayersTime(_) | GoMode::Infinite => GoMode::Time(limits.time_ms),
    }
}

fn option_range(option: &UciOptionConfig) -> Option<(i64, i64)> {
    match option {
        UciOptionConfig::Spin {
            min: Some(min),
            max: Some(max),
            ..
        } => Some((*min, (*max).max(*min))),
        _ => None,
    }
}

fn spin_option<'a>(options: &'a [UciOptionConfig], name: &str) -> Option<&'a UciOptionConfig> {
    options
        .iter()
        .find(|option| option.get_name().eq_ignore_ascii_case(name))
        .filter(|option| matches!(option, UciOptionConfig::Spin { .. }))
}

fn limits_for_elo(elo: u16) -> Option<SearchLimits> {
    if elo >= MAX_STRENGTH_ELO {
        return None;
    }

    let scaled = (elo.saturating_sub(MIN_STRENGTH_ELO) as u64 * 1000)
        / (MAX_STRENGTH_ELO - MIN_STRENGTH_ELO) as u64;

    Some(SearchLimits {
        depth: 1 + (scaled * 23 / 1000) as u32,
        nodes: 1_000u32.saturating_mul(1u32 << (scaled * 12 / 1000) as u32),
        time_ms: 100 + (scaled * 2900 / 1000) as u32,
    })
}

pub fn configure_strength(
    options: &[UciOptionConfig],
    requested_elo: u16,
) -> (Vec<EngineOption>, Option<SearchLimits>) {
    let requested_elo = requested_elo.clamp(MIN_STRENGTH_ELO, MAX_STRENGTH_ELO);
    if requested_elo == MAX_STRENGTH_ELO {
        return (Vec::new(), None);
    }

    let has_limit_strength = options.iter().any(|option| {
        matches!(
            option,
            UciOptionConfig::Check { name, .. }
                if name.eq_ignore_ascii_case("UCI_LimitStrength")
        )
    });

    if let Some(elo_option) = spin_option(options, "UCI_Elo").filter(|_| has_limit_strength) {
        if let Some((min, max)) = option_range(elo_option) {
            let elo = i64::from(requested_elo);
            let effective_elo = elo.clamp(min, max);
            let settings = vec![
                EngineOption {
                    name: "UCI_LimitStrength".to_string(),
                    value: "true".to_string(),
                },
                EngineOption {
                    name: "UCI_Elo".to_string(),
                    value: effective_elo.to_string(),
                },
            ];

            let limits = (elo < min).then(|| limits_for_elo(requested_elo)).flatten();
            return (settings, limits);
        }
    }

    if let Some(skill_option) = spin_option(options, "Skill Level") {
        if let Some((min, max)) = option_range(skill_option) {
            let range = (MAX_STRENGTH_ELO - MIN_STRENGTH_ELO) as i64;
            let offset =
                (i64::from(requested_elo - MIN_STRENGTH_ELO) * (max - min) + range / 2) / range;
            return (
                vec![EngineOption {
                    name: "Skill Level".to_string(),
                    value: (min + offset).to_string(),
                }],
                None,
            );
        }
    }

    (Vec::new(), limits_for_elo(requested_elo))
}

pub fn set_option_command(name: &str, value: &str) -> String {
    format!("setoption name {name} value {value}")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn options() -> Vec<UciOptionConfig> {
        vec![
            UciOptionConfig::Check {
                name: "UCI_LimitStrength".to_string(),
                default: Some(false),
            },
            UciOptionConfig::Spin {
                name: "UCI_Elo".to_string(),
                default: Some(1350),
                min: Some(1350),
                max: Some(2850),
            },
        ]
    }

    #[test]
    fn configures_uci_elo_with_advertised_range() {
        let (settings, limits) = configure_strength(&options(), 2000);
        assert_eq!(
            settings,
            vec![
                EngineOption {
                    name: "UCI_LimitStrength".to_string(),
                    value: "true".to_string(),
                },
                EngineOption {
                    name: "UCI_Elo".to_string(),
                    value: "2000".to_string(),
                },
            ]
        );
        assert_eq!(limits, None);
    }

    #[test]
    fn default_maximum_strength_leaves_engines_unrestricted() {
        assert_eq!(DEFAULT_STRENGTH_ELO, MAX_STRENGTH_ELO);

        let skill_options = vec![UciOptionConfig::Spin {
            name: "Skill Level".to_string(),
            default: Some(20),
            min: Some(0),
            max: Some(20),
        }];

        for engine_options in [options(), skill_options, Vec::new()] {
            let (settings, limits) = configure_strength(&engine_options, DEFAULT_STRENGTH_ELO);
            assert!(settings.is_empty());
            assert_eq!(limits, None);
        }
    }

    #[test]
    fn caps_search_when_requested_elo_is_below_engine_minimum() {
        let (settings, limits) = configure_strength(&options(), MIN_STRENGTH_ELO);
        assert_eq!(settings[1].value, "1350");
        assert!(limits.is_some());
    }

    #[test]
    fn maps_skill_level_and_caps_engines_without_strength_options() {
        let skill = vec![UciOptionConfig::Spin {
            name: "Skill Level".to_string(),
            default: Some(20),
            min: Some(0),
            max: Some(20),
        }];
        let (settings, limits) = configure_strength(&skill, 1800);
        assert_eq!(settings[0].value, "10");
        assert_eq!(limits, None);

        let (settings, limits) = configure_strength(&[], 1800);
        assert!(settings.is_empty());
        assert!(limits.is_some());
    }

    #[test]
    fn prefers_skill_level_when_uci_elo_has_no_limit_strength_switch() {
        let mut engine_options = options();
        engine_options.retain(|option| {
            !matches!(
                option,
                UciOptionConfig::Check { name, .. }
                    if name.eq_ignore_ascii_case("UCI_LimitStrength")
            )
        });
        engine_options.push(UciOptionConfig::Spin {
            name: "Skill Level".to_string(),
            default: Some(20),
            min: Some(0),
            max: Some(20),
        });

        let (settings, limits) = configure_strength(&engine_options, 1800);

        assert_eq!(
            settings,
            vec![EngineOption {
                name: "Skill Level".to_string(),
                value: "10".to_string(),
            }]
        );
        assert_eq!(limits, None);
    }

    #[test]
    fn selected_strength_changes_the_uci_commands() {
        let commands_for = |elo| {
            let (settings, _) = configure_strength(&options(), elo);
            settings
                .iter()
                .map(|option| set_option_command(&option.name, &option.value))
                .collect::<Vec<_>>()
        };

        let lower_strength = commands_for(1400);
        let higher_strength = commands_for(2400);

        assert_eq!(lower_strength[1], "setoption name UCI_Elo value 1400");
        assert_eq!(higher_strength[1], "setoption name UCI_Elo value 2400");
        assert_ne!(lower_strength, higher_strength);
    }

    #[test]
    fn caps_search_mode_and_clock_time_without_changing_clock_values() {
        let limits = SearchLimits {
            depth: 8,
            nodes: 100_000,
            time_ms: 1500,
        };
        assert_eq!(
            cap_go_mode(GoMode::Depth(24), limits, None),
            GoMode::Depth(8)
        );
        assert_eq!(
            cap_go_mode(GoMode::Nodes(500_000), limits, None),
            GoMode::Nodes(100_000)
        );
        assert_eq!(
            cap_go_mode(GoMode::Time(5000), limits, None),
            GoMode::Time(1500)
        );
        assert_eq!(
            cap_go_mode(GoMode::Depth(24), limits, Some(10_000)),
            GoMode::Time(1500)
        );
        assert_eq!(
            cap_go_mode(GoMode::Depth(24), limits, Some(120)),
            GoMode::Time(20)
        );
    }
}
