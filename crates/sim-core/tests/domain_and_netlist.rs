//! Comprehensive unit & validation parity tests for `sim-core` domain types and `ValidatedNetlist::try_from` (`STYLE-TEST-001`).

use std::error::Error;

use sim_core::{
    BitWidth, ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, InputKind, LoadMode,
    LogicLevel, NetlistError, NetlistGeneration, NodeCount, NodeId, PinDirection, PinIndex,
    PokeOutcome, RawComponent, RawComponentParams, RawNetlist, RawPinBinding, SchemaVersion,
    StepClockOutcome, Tick, TickCount, ValidatedNetlist, MAX_SAFE_COMPONENT_ID,
    SUPPORTED_SCHEMA_VERSION,
};

fn pin(node: u32) -> RawPinBinding {
    RawPinBinding {
        bit_width: 1,
        nodes: vec![node],
    }
}

fn comp(
    id: u64,
    type_id: &str,
    inputs: Vec<RawPinBinding>,
    outputs: Vec<RawPinBinding>,
    params: RawComponentParams,
) -> RawComponent {
    RawComponent {
        id,
        type_id: type_id.to_string(),
        inputs,
        outputs,
        params,
    }
}

fn base_netlist(node_count: u32, components: Vec<RawComponent>) -> RawNetlist {
    RawNetlist {
        schema_version: 1,
        netlist_generation: 1,
        node_count,
        components,
    }
}

#[test]
fn logic_level_and_domain_enums_cover_all_variants() {
    assert_eq!(LogicLevel::Low.invert(), LogicLevel::High);
    assert_eq!(LogicLevel::High.invert(), LogicLevel::Low);
    assert_eq!(LogicLevel::from_u8(0), Some(LogicLevel::Low));
    assert_eq!(LogicLevel::from_u8(1), Some(LogicLevel::High));
    assert_eq!(LogicLevel::from_u8(2), None);
    assert_eq!(LogicLevel::from_u8(u8::MAX), None);
    assert_eq!(LogicLevel::Low.as_u8(), 0);
    assert_eq!(LogicLevel::High.as_u8(), 1);

    assert_eq!(InputKind::from_u8(0), None);
    assert_eq!(InputKind::from_u8(1), Some(InputKind::ButtonSet));
    assert_eq!(InputKind::from_u8(2), Some(InputKind::SwitchSet));
    assert_eq!(InputKind::from_u8(3), None);
    assert_eq!(InputKind::ButtonSet.as_u8(), 1);
    assert_eq!(InputKind::SwitchSet.as_u8(), 2);

    assert_eq!(StepClockOutcome::ClockEdgeReached.as_u32(), 1);
    assert_eq!(StepClockOutcome::NoClocks.as_u32(), 2);
    assert_eq!(StepClockOutcome::BudgetExhausted.as_u32(), 3);

    assert_eq!(PinDirection::Input.as_str(), "input");
    assert_eq!(PinDirection::Output.as_str(), "output");
    assert_eq!(PinDirection::Input.to_string(), "input");
    assert_eq!(PinDirection::Output.to_string(), "output");

    assert_ne!(LoadMode::ColdReset, LoadMode::PreserveState);
    assert_ne!(PokeOutcome::Applied, PokeOutcome::Ignored);
    assert_eq!(BitWidth::ONE, BitWidth(1));
    assert_eq!(SUPPORTED_SCHEMA_VERSION, SchemaVersion(1));
    assert_eq!(Tick(0), Tick(0));
    assert_eq!(TickCount(42), TickCount(42));
}

#[test]
fn semantic_newtype_boundaries_are_enforced() {
    assert_eq!(MAX_SAFE_COMPONENT_ID, 9_007_199_254_740_991);
    assert_eq!(ComponentId::new(0), None);
    assert_eq!(ComponentId::new(1), Some(ComponentId(1)));
    assert_eq!(
        ComponentId::new(MAX_SAFE_COMPONENT_ID),
        Some(ComponentId(MAX_SAFE_COMPONENT_ID))
    );
    assert_eq!(ComponentId::new(MAX_SAFE_COMPONENT_ID + 1), None);
    assert_eq!(ComponentId::new(u64::MAX), None);

    assert_eq!(HalfPeriodTicks::new(0), None);
    let Some(hp_one) = HalfPeriodTicks::new(1) else {
        panic!("HalfPeriodTicks::new(1) must succeed");
    };
    assert_eq!(hp_one.get(), 1);
    let Some(hp_max) = HalfPeriodTicks::new(u64::MAX) else {
        panic!("HalfPeriodTicks::new(u64::MAX) must succeed");
    };
    assert_eq!(hp_max.get(), u64::MAX);

    assert_eq!(NetlistGeneration::new(0), None);
    let Some(gen_one) = NetlistGeneration::new(1) else {
        panic!("NetlistGeneration::new(1) must succeed");
    };
    assert_eq!(gen_one.get(), 1);
    let Some(gen_max) = NetlistGeneration::new(u32::MAX) else {
        panic!("NetlistGeneration::new(u32::MAX) must succeed");
    };
    assert_eq!(gen_max.get(), u32::MAX);
}

#[test]
fn component_kind_id_catalog_metadata_matches_spec() {
    let cases = [
        (
            "gate_not",
            ComponentKindId::GateNot,
            1_u8,
            1_u8,
            &["in"][..],
            &["out"][..],
        ),
        (
            "gate_and",
            ComponentKindId::GateAnd,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "gate_nand",
            ComponentKindId::GateNand,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "gate_or",
            ComponentKindId::GateOr,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "gate_nor",
            ComponentKindId::GateNor,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        (
            "gate_xor",
            ComponentKindId::GateXor,
            2,
            1,
            &["a", "b"],
            &["out"],
        ),
        ("io_button", ComponentKindId::IoButton, 0, 1, &[], &["out"]),
        ("io_switch", ComponentKindId::IoSwitch, 0, 1, &[], &["out"]),
        ("io_clock", ComponentKindId::IoClock, 0, 1, &[], &["out"]),
        ("io_led", ComponentKindId::IoLed, 1, 0, &["in"], &[]),
    ];

    for (type_id, expected_id, in_arity, out_arity, in_names, out_names) in cases {
        assert_eq!(ComponentKindId::from_type_id(type_id), Some(expected_id));
        assert_eq!(expected_id.as_type_id(), type_id);
        assert_eq!(expected_id.input_arity(), in_arity);
        assert_eq!(expected_id.output_arity(), out_arity);
        assert_eq!(expected_id.input_pin_names(), in_names);
        assert_eq!(expected_id.output_pin_names(), out_names);
        assert_eq!(expected_id.input_pin_names().len(), usize::from(in_arity));
        assert_eq!(expected_id.output_pin_names().len(), usize::from(out_arity));
    }

    assert_eq!(ComponentKindId::from_type_id(""), None);
    assert_eq!(ComponentKindId::from_type_id("gate_xnor"), None);
    assert_eq!(ComponentKindId::from_type_id("GATE_NOT"), None);
}

#[test]
fn validates_all_ten_component_kinds_in_single_netlist() {
    let raw = RawNetlist {
        schema_version: 1,
        netlist_generation: 42,
        node_count: 10,
        components: vec![
            comp(
                1,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
            comp(
                2,
                "io_switch",
                vec![],
                vec![pin(1)],
                RawComponentParams {
                    default_state: Some(1),
                    half_period_ticks: None,
                },
            ),
            comp(
                3,
                "io_clock",
                vec![],
                vec![pin(2)],
                RawComponentParams {
                    default_state: None,
                    half_period_ticks: Some(10),
                },
            ),
            comp(
                4,
                "gate_not",
                vec![pin(0)],
                vec![pin(3)],
                RawComponentParams::default(),
            ),
            comp(
                5,
                "gate_and",
                vec![pin(0), pin(1)],
                vec![pin(4)],
                RawComponentParams::default(),
            ),
            comp(
                6,
                "gate_nand",
                vec![pin(1), pin(2)],
                vec![pin(5)],
                RawComponentParams::default(),
            ),
            comp(
                7,
                "gate_or",
                vec![pin(2), pin(3)],
                vec![pin(6)],
                RawComponentParams::default(),
            ),
            comp(
                8,
                "gate_nor",
                vec![pin(3), pin(4)],
                vec![pin(7)],
                RawComponentParams::default(),
            ),
            comp(
                9,
                "gate_xor",
                vec![pin(4), pin(5)],
                vec![pin(8)],
                RawComponentParams::default(),
            ),
            comp(
                10,
                "io_led",
                vec![pin(8)],
                vec![],
                RawComponentParams::default(),
            ),
        ],
    };

    let Ok(validated) = ValidatedNetlist::try_from(raw) else {
        panic!("expected all-10-components netlist to validate");
    };

    assert_eq!(validated.schema_version(), SchemaVersion(1));
    assert_eq!(validated.netlist_generation().get(), 42);
    assert_eq!(validated.node_count(), NodeCount(10));
    assert_eq!(validated.components().len(), 10);

    let Some(hp10) = HalfPeriodTicks::new(10) else {
        panic!("10 is non-zero");
    };
    let expected = [
        (
            ComponentId(1),
            ComponentKind::IoButton { output: NodeId(0) },
            Some(NodeId(0)),
            ComponentKindId::IoButton,
            "io_button",
        ),
        (
            ComponentId(2),
            ComponentKind::IoSwitch {
                output: NodeId(1),
                default_state: LogicLevel::High,
            },
            Some(NodeId(1)),
            ComponentKindId::IoSwitch,
            "io_switch",
        ),
        (
            ComponentId(3),
            ComponentKind::IoClock {
                output: NodeId(2),
                half_period: hp10,
            },
            Some(NodeId(2)),
            ComponentKindId::IoClock,
            "io_clock",
        ),
        (
            ComponentId(4),
            ComponentKind::GateNot {
                input: NodeId(0),
                output: NodeId(3),
            },
            Some(NodeId(3)),
            ComponentKindId::GateNot,
            "gate_not",
        ),
        (
            ComponentId(5),
            ComponentKind::GateAnd {
                a: NodeId(0),
                b: NodeId(1),
                output: NodeId(4),
            },
            Some(NodeId(4)),
            ComponentKindId::GateAnd,
            "gate_and",
        ),
        (
            ComponentId(6),
            ComponentKind::GateNand {
                a: NodeId(1),
                b: NodeId(2),
                output: NodeId(5),
            },
            Some(NodeId(5)),
            ComponentKindId::GateNand,
            "gate_nand",
        ),
        (
            ComponentId(7),
            ComponentKind::GateOr {
                a: NodeId(2),
                b: NodeId(3),
                output: NodeId(6),
            },
            Some(NodeId(6)),
            ComponentKindId::GateOr,
            "gate_or",
        ),
        (
            ComponentId(8),
            ComponentKind::GateNor {
                a: NodeId(3),
                b: NodeId(4),
                output: NodeId(7),
            },
            Some(NodeId(7)),
            ComponentKindId::GateNor,
            "gate_nor",
        ),
        (
            ComponentId(9),
            ComponentKind::GateXor {
                a: NodeId(4),
                b: NodeId(5),
                output: NodeId(8),
            },
            Some(NodeId(8)),
            ComponentKindId::GateXor,
            "gate_xor",
        ),
        (
            ComponentId(10),
            ComponentKind::IoLed { input: NodeId(8) },
            None,
            ComponentKindId::IoLed,
            "io_led",
        ),
    ];

    for (actual, (exp_id, exp_kind, exp_out, exp_kind_id, exp_type_id)) in
        validated.components().iter().zip(expected.iter())
    {
        assert_eq!(actual.id(), *exp_id);
        assert_eq!(actual.kind(), *exp_kind);
        assert_eq!(actual.kind().output_node(), *exp_out);
        assert_eq!(actual.kind().kind_id(), *exp_kind_id);
        assert_eq!(actual.kind().as_type_id(), *exp_type_id);
    }
}

#[test]
fn allows_empty_netlists_and_huge_node_count_without_oom() {
    let empty_zero = base_netlist(0, vec![]);
    let Ok(v0) = ValidatedNetlist::try_from(empty_zero) else {
        panic!("node_count == 0 with empty components must be valid");
    };
    assert_eq!(v0.node_count(), NodeCount(0));
    assert!(v0.components().is_empty());

    let empty_positive = base_netlist(16, vec![]);
    let Ok(v16) = ValidatedNetlist::try_from(empty_positive) else {
        panic!("node_count > 0 with empty components must be valid");
    };
    assert_eq!(v16.node_count(), NodeCount(16));
    assert!(v16.components().is_empty());

    let huge_empty = base_netlist(u32::MAX, vec![]);
    let Ok(vhuge) = ValidatedNetlist::try_from(huge_empty) else {
        panic!("node_count == u32::MAX with empty components must succeed without OOM");
    };
    assert_eq!(vhuge.node_count(), NodeCount(u32::MAX));
    assert!(vhuge.components().is_empty());
}

#[test]
fn allows_self_loops_multi_fanout_and_unused_params() {
    let raw = base_netlist(
        3,
        vec![
            comp(
                1,
                "gate_not",
                vec![pin(0)],
                vec![pin(0)],
                RawComponentParams {
                    default_state: Some(99),
                    half_period_ticks: Some(0),
                },
            ),
            comp(
                2,
                "gate_and",
                vec![pin(0), pin(0)],
                vec![pin(1)],
                RawComponentParams::default(),
            ),
            comp(
                3,
                "gate_or",
                vec![pin(0), pin(1)],
                vec![pin(2)],
                RawComponentParams::default(),
            ),
            comp(
                MAX_SAFE_COMPONENT_ID,
                "io_led",
                vec![pin(0)],
                vec![],
                RawComponentParams {
                    default_state: Some(1),
                    half_period_ticks: Some(0),
                },
            ),
        ],
    );

    let Ok(validated) = ValidatedNetlist::try_from(raw) else {
        panic!("self-loop, multi-fanout, MAX_SAFE_COMPONENT_ID, and unused params must be valid");
    };
    assert_eq!(validated.components().len(), 4);
}

#[test]
fn rejects_all_nine_netlist_error_variants_with_accurate_diagnostics() {
    // 1. UnsupportedSchemaVersion
    let err_schema = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 2,
        netlist_generation: 1,
        node_count: 0,
        components: vec![],
    });
    assert_eq!(
        err_schema,
        Err(NetlistError::UnsupportedSchemaVersion { found: 2 })
    );
    if let Err(err) = err_schema {
        assert_eq!(err.diagnostic_kind(), "UnsupportedSchemaVersion");
        assert_eq!(err.component_id(), None);
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
        assert!(err.source().is_none());
        assert!(err.to_string().contains('2'));
    }

    // 2. InvalidComponentId (0 and MAX_SAFE_COMPONENT_ID + 1)
    for bad_id in [0_u64, MAX_SAFE_COMPONENT_ID + 1] {
        let err_id = ValidatedNetlist::try_from(base_netlist(
            1,
            vec![comp(
                bad_id,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            )],
        ));
        assert_eq!(
            err_id,
            Err(NetlistError::InvalidComponentId { raw_id: bad_id })
        );
        if let Err(err) = err_id {
            assert_eq!(err.diagnostic_kind(), "InvalidComponentId");
            assert_eq!(err.component_id(), None);
            assert_eq!(err.secondary_component_id(), None);
            assert_eq!(err.node_id(), None);
        }
    }

    // 3. DuplicateComponentId
    let err_dup = ValidatedNetlist::try_from(base_netlist(
        2,
        vec![
            comp(
                7,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
            comp(
                7,
                "io_button",
                vec![],
                vec![pin(1)],
                RawComponentParams::default(),
            ),
        ],
    ));
    assert_eq!(
        err_dup,
        Err(NetlistError::DuplicateComponentId {
            component_id: ComponentId(7),
        })
    );
    if let Err(err) = err_dup {
        assert_eq!(err.diagnostic_kind(), "DuplicateComponentId");
        assert_eq!(err.component_id(), Some(ComponentId(7)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    // 4. UnknownComponentType
    let err_type = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![comp(
            3,
            "gate_magic",
            vec![],
            vec![],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_type,
        Err(NetlistError::UnknownComponentType {
            component_id: ComponentId(3),
            type_id: "gate_magic".to_string(),
        })
    );
    if let Err(err) = err_type {
        assert_eq!(err.diagnostic_kind(), "UnknownComponentType");
        assert_eq!(err.component_id(), Some(ComponentId(3)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    // 5. InvalidPinArity (Input and Output)
    let err_in_arity = ValidatedNetlist::try_from(base_netlist(
        2,
        vec![comp(
            4,
            "gate_and",
            vec![pin(0)],
            vec![pin(1)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_in_arity,
        Err(NetlistError::InvalidPinArity {
            component_id: ComponentId(4),
            direction: PinDirection::Input,
            expected: 2,
            found: 1,
        })
    );
    if let Err(err) = err_in_arity {
        assert_eq!(err.diagnostic_kind(), "InvalidPinArity");
        assert_eq!(err.component_id(), Some(ComponentId(4)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    let err_out_arity = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![comp(
            5,
            "io_led",
            vec![pin(0)],
            vec![pin(0)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_out_arity,
        Err(NetlistError::InvalidPinArity {
            component_id: ComponentId(5),
            direction: PinDirection::Output,
            expected: 0,
            found: 1,
        })
    );

    // 6. UnsupportedBitWidth (bit_width != 1 and nodes.len() != 1)
    let err_bw_width = ValidatedNetlist::try_from(base_netlist(
        2,
        vec![comp(
            6,
            "gate_not",
            vec![RawPinBinding {
                bit_width: 2,
                nodes: vec![0, 1],
            }],
            vec![pin(1)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_bw_width,
        Err(NetlistError::UnsupportedBitWidth {
            component_id: ComponentId(6),
            pin: PinIndex(0),
            found_bit_width: 2,
            found_nodes: 2,
        })
    );
    if let Err(err) = err_bw_width {
        assert_eq!(err.diagnostic_kind(), "UnsupportedBitWidth");
        assert_eq!(err.component_id(), Some(ComponentId(6)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    let err_bw_nodes = ValidatedNetlist::try_from(base_netlist(
        2,
        vec![comp(
            6,
            "gate_and",
            vec![
                pin(0),
                RawPinBinding {
                    bit_width: 1,
                    nodes: vec![],
                },
            ],
            vec![pin(1)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_bw_nodes,
        Err(NetlistError::UnsupportedBitWidth {
            component_id: ComponentId(6),
            pin: PinIndex(1),
            found_bit_width: 1,
            found_nodes: 0,
        })
    );

    // 7. NodeOutOfBounds (node_count == 0 and node_id == node_count)
    let err_oob_zero = ValidatedNetlist::try_from(base_netlist(
        0,
        vec![comp(
            8,
            "io_button",
            vec![],
            vec![pin(0)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_oob_zero,
        Err(NetlistError::NodeOutOfBounds {
            component_id: ComponentId(8),
            node_id: 0,
            node_count: 0,
        })
    );
    if let Err(err) = err_oob_zero {
        assert_eq!(err.diagnostic_kind(), "NodeOutOfBounds");
        assert_eq!(err.component_id(), Some(ComponentId(8)));
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), Some(0));
    }

    let err_oob_eq = ValidatedNetlist::try_from(base_netlist(
        4,
        vec![comp(
            9,
            "io_led",
            vec![pin(4)],
            vec![],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err_oob_eq,
        Err(NetlistError::NodeOutOfBounds {
            component_id: ComponentId(9),
            node_id: 4,
            node_count: 4,
        })
    );

    // 8. MultiDriverNode
    let err_multi = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![
            comp(
                10,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
            comp(
                11,
                "io_switch",
                vec![],
                vec![pin(0)],
                RawComponentParams {
                    default_state: Some(0),
                    half_period_ticks: None,
                },
            ),
        ],
    ));
    assert_eq!(
        err_multi,
        Err(NetlistError::MultiDriverNode {
            node_id: NodeId(0),
            first_driver: ComponentId(10),
            second_driver: ComponentId(11),
        })
    );
    if let Err(err) = err_multi {
        assert_eq!(err.diagnostic_kind(), "MultiDriverNode");
        assert_eq!(err.component_id(), Some(ComponentId(10)));
        assert_eq!(err.secondary_component_id(), Some(ComponentId(11)));
        assert_eq!(err.node_id(), Some(0));
    }

    // 9. InvalidParam (netlistGeneration == 0, io_switch missing/invalid, io_clock missing/0)
    let err_gen = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 1,
        netlist_generation: 0,
        node_count: 0,
        components: vec![],
    });
    match &err_gen {
        Err(NetlistError::InvalidParam {
            component_id: None,
            param: "netlistGeneration",
            ..
        }) => {}
        other => panic!("expected netlistGeneration InvalidParam, got {other:?}"),
    }
    if let Err(err) = err_gen {
        assert_eq!(err.diagnostic_kind(), "InvalidParam");
        assert_eq!(err.component_id(), None);
        assert_eq!(err.secondary_component_id(), None);
        assert_eq!(err.node_id(), None);
    }

    for bad_default in [None, Some(2_u8), Some(u8::MAX)] {
        let err_sw = ValidatedNetlist::try_from(base_netlist(
            1,
            vec![comp(
                12,
                "io_switch",
                vec![],
                vec![pin(0)],
                RawComponentParams {
                    default_state: bad_default,
                    half_period_ticks: None,
                },
            )],
        ));
        match &err_sw {
            Err(NetlistError::InvalidParam {
                component_id: Some(ComponentId(12)),
                param: "defaultState",
                ..
            }) => {}
            other => {
                panic!("expected defaultState InvalidParam for {bad_default:?}, got {other:?}")
            }
        }
    }

    for bad_hp in [None, Some(0_u64)] {
        let err_clk = ValidatedNetlist::try_from(base_netlist(
            1,
            vec![comp(
                13,
                "io_clock",
                vec![],
                vec![pin(0)],
                RawComponentParams {
                    default_state: None,
                    half_period_ticks: bad_hp,
                },
            )],
        ));
        match &err_clk {
            Err(NetlistError::InvalidParam {
                component_id: Some(ComponentId(13)),
                param: "halfPeriodTicks",
                ..
            }) => {}
            other => panic!("expected halfPeriodTicks InvalidParam for {bad_hp:?}, got {other:?}"),
        }
    }
}

#[test]
fn enforces_fail_fast_validation_precedence() {
    // 1. schema_version takes precedence over netlist_generation == 0 and bad component
    let err1 = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 99,
        netlist_generation: 0,
        node_count: 0,
        components: vec![comp(
            0,
            "bad",
            vec![],
            vec![],
            RawComponentParams::default(),
        )],
    });
    assert_eq!(
        err1,
        Err(NetlistError::UnsupportedSchemaVersion { found: 99 })
    );

    // 2. netlist_generation == 0 takes precedence over InvalidComponentId
    let err2 = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 1,
        netlist_generation: 0,
        node_count: 0,
        components: vec![comp(
            0,
            "bad",
            vec![],
            vec![],
            RawComponentParams::default(),
        )],
    });
    match err2 {
        Err(NetlistError::InvalidParam {
            component_id: None,
            param: "netlistGeneration",
            ..
        }) => {}
        other => panic!("expected netlistGeneration InvalidParam, got {other:?}"),
    }

    // 3. Component 0 error takes precedence over Component 1 error
    let err3 = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![
            comp(
                1,
                "unknown_kind",
                vec![],
                vec![],
                RawComponentParams::default(),
            ),
            comp(
                0,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
        ],
    ));
    assert_eq!(
        err3,
        Err(NetlistError::UnknownComponentType {
            component_id: ComponentId(1),
            type_id: "unknown_kind".to_string(),
        })
    );

    // 4. Within a component: input arity -> input bitwidth -> input bounds -> output arity -> output bitwidth -> output bounds -> multi-driver -> params
    let err4 = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![comp(
            1,
            "gate_not",
            vec![],
            vec![pin(99)],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err4,
        Err(NetlistError::InvalidPinArity {
            component_id: ComponentId(1),
            direction: PinDirection::Input,
            expected: 1,
            found: 0,
        })
    );

    let err5 = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![comp(
            1,
            "gate_not",
            vec![pin(5)],
            vec![RawPinBinding {
                bit_width: 8,
                nodes: vec![0],
            }],
            RawComponentParams::default(),
        )],
    ));
    assert_eq!(
        err5,
        Err(NetlistError::NodeOutOfBounds {
            component_id: ComponentId(1),
            node_id: 5,
            node_count: 1,
        })
    );

    // Multi-driver checked before params (io_switch with colliding output AND missing defaultState fails on MultiDriverNode)
    let err6 = ValidatedNetlist::try_from(base_netlist(
        1,
        vec![
            comp(
                1,
                "io_button",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
            comp(
                2,
                "io_switch",
                vec![],
                vec![pin(0)],
                RawComponentParams::default(),
            ),
        ],
    ));
    assert_eq!(
        err6,
        Err(NetlistError::MultiDriverNode {
            node_id: NodeId(0),
            first_driver: ComponentId(1),
            second_driver: ComponentId(2),
        })
    );
}
