// SPDX-License-Identifier: MIT
pragma solidity >=0.6.0 <0.9.0;

enum Interval {
    Daily,
    Weekly,
    Monthly,
    Quaterly,
    Annually
}

library IntervalUtils {
    // Fixed lengths, so a renewal moves a date by the same number of seconds every time
    function length(Interval interval) internal pure returns (uint256) {
        if (interval == Interval.Daily) {
            return 1 days;
        } else if (interval == Interval.Weekly) {
            return 7 days;
        } else if (interval == Interval.Monthly) {
            return 30 days;
        } else if (interval == Interval.Quaterly) {
            return 90 days;
        }

        return 365 days;
    }
}
